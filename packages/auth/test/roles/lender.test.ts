/**
 * Tester for a lender (docs/review/ROLE_REVIEW.md section 7): sees only what it should, when it
 * should; every view is on the record; fair treatment against other lenders. Uses Demo Bank's
 * admin and credit users, a read-only viewer, and Demo NBFC as the outsider.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { answerQuestion, askQuestion, decideWaiver, downloadRoomItem, exportDealPack, lenderDealRoom, lenderOpportunities, lenderWaivers, releaseAnswer, requestWaiver, shareInRoom, signNda, submitCommitment } from "@msme/core";
import { closeDb, commitments, dealLenders, dealQuestions, dealViews, devOutbox, documents, getDb, lenders, monitoringAlerts } from "@msme/db";
import { A, ctxFor, demoDeal, gap, newUser, refused, show } from "./_fixtures";

afterAll(() => closeDb());

let dealId = "";
let dlId = "";
let bankOrg = "";

beforeAll(async () => {
  const d = await demoDeal("Lender room deal", { amountRupees: 20_000_000, toRoom: true });
  dealId = d.id;
  const [bank] = await getDb().select().from(lenders).where(eq(lenders.code, "LN-BANK1"));
  bankOrg = bank!.orgId;
  const [dl] = await getDb().select().from(dealLenders).where(and(eq(dealLenders.dealId, dealId), eq(dealLenders.lenderId, bank!.id)));
  dlId = dl!.id;
}, 180_000);

describe("Lender: access, the record and fair treatment", () => {
  it("before the NDA the bank sees a teaser with no borrower name and cannot open the room", async () => {
    const opp = (await lenderOpportunities(await ctxFor(A.bankAdmin))).find((o) => o.dealId === dealId);
    expect(opp).toBeDefined();
    expect(opp!.deal).toBeNull();
    expect(show(opp)).not.toContain("Precision Castings");
    await refused(lenderDealRoom(await ctxFor(A.bankCredit), dealId), "NO_ACCESS", "NO_GRANT");
  });

  it("after the NDA the room opens, names the borrower, and the opening is logged", async () => {
    await signNda(await ctxFor(A.bankAdmin), { dealLenderId: dlId, fullName: "Leela Lender", confirm: true });
    const room = await lenderDealRoom(await ctxFor(A.bankCredit), dealId);
    expect(room.borrower).toContain("Precision Castings");
    const views = await getDb().select().from(dealViews).where(and(eq(dealViews.dealId, dealId), eq(dealViews.action, "open_room")));
    expect(views.length).toBeGreaterThan(0);
  });

  it("the structuring lead is told when a lender signs an NDA (fixed: DEF-5)", async () => {
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.structuring));
    expect(show(mail)).toContain("signed the NDA");
  });

  it("a lender with no grant on the deal (Demo NBFC) cannot open the room", async () => {
    await refused(lenderDealRoom(await ctxFor(A.nbfcAdmin), dealId), "NO_ACCESS", "NO_GRANT", "NO_PERMISSION");
  });

  it("the information memorandum download is logged and watermarked with the bank's name", async () => {
    const item = await shareInRoom(await ctxFor(A.structuring), { dealId, memo: true });
    const file = await downloadRoomItem(await ctxFor(A.bankCredit), item.id);
    expect(Buffer.from(file.bytes).toString("latin1")).toMatch(/Demo Bank/);
    const views = await getDb().select().from(dealViews).where(and(eq(dealViews.dealId, dealId), eq(dealViews.action, "download")));
    expect(views.length).toBeGreaterThan(0);
  });

  it("a borrower's answer reaches lenders only after staff release it (fixed: DEF-2)", async () => {
    const q = await askQuestion(await ctxFor(A.bankCredit), { dealId, question: "What share of sales goes to the top two customers?" });
    const qid = (q as { id?: string }).id ?? (await getDb().select().from(dealQuestions).where(eq(dealQuestions.dealId, dealId)))[0]!.id;
    await answerQuestion(await ctxFor(A.accounts), { questionId: qid, answer: "Sixty-two percent across two auto makers (synthetic)" });
    let room = await lenderDealRoom(await ctxFor(A.bankCredit), dealId);
    expect(show(room.questions)).not.toContain("Sixty-two percent");
    await releaseAnswer(await ctxFor(A.structuring), qid);
    room = await lenderDealRoom(await ctxFor(A.bankCredit), dealId);
    expect(show(room.questions)).toContain("Sixty-two percent");
  });

  it("a read-only lender viewer cannot commit", async () => {
    const viewer = await newUser(bankOrg, "lender_viewer", "Bank Viewer");
    await refused(submitCommitment(viewer, { dealId, amountRupees: 20_000_000, ratePct: 10.5, tenorMonths: 60, status: "firm" }), "NO_PERMISSION", "READ_ONLY");
  });

  it("withdrawing a firm commitment needs a reason, and the borrower is told", async () => {
    const credit = await ctxFor(A.bankCredit);
    await submitCommitment(credit, { dealId, amountRupees: 20_000_000, ratePct: 10.5, tenorMonths: 60, status: "firm" });
    await refused(submitCommitment(credit, { dealId, amountRupees: 20_000_000, ratePct: 10.5, tenorMonths: 60, status: "withdrawn" }), "REASON_REQUIRED");
    await submitCommitment(credit, { dealId, amountRupees: 20_000_000, ratePct: 10.5, tenorMonths: 60, status: "withdrawn", withdrawnReason: "Our sector limit for castings is now full (synthetic)" });
    const [c] = await getDb().select().from(commitments).where(and(eq(commitments.dealId, dealId), eq(commitments.lenderOrgId, bankOrg)));
    expect(c).toMatchObject({ status: "withdrawn", withdrawnReason: "Our sector limit for castings is now full (synthetic)" });
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.owner)).orderBy(desc(devOutbox.createdAt)).limit(5);
    expect(show(mail)).toContain("sector limit for castings");
  });

  gap("LEN-1", "a borrower's own file downloaded from the room carries the lender's watermark", async () => {
    const [doc] = await getDb().select().from(documents).where(and(eq(documents.dealId, dealId), eq(documents.reviewStatus, "accepted")));
    expect(doc).toBeDefined();
    const item = await shareInRoom(await ctxFor(A.structuring), { dealId, documentId: doc!.id });
    const file = await downloadRoomItem(await ctxFor(A.bankCredit), item.id);
    expect(Buffer.from(file.bytes).toString("latin1")).toMatch(/Demo Bank/);
  });

  it("the lender can export the deal pack in a structured format for its own systems, and the export is logged", async () => {
    const pack = await exportDealPack(await ctxFor(A.bankCredit), dealId);
    expect(pack).toMatchObject({ format: "msme-syndication.deal-pack", version: 1 });
    expect(pack.deal.borrower).toContain("Precision Castings");
    expect(typeof pack.deal.amountPaise).toBe("string");
    expect(JSON.parse(JSON.stringify(pack)).deal.code).toBe(pack.deal.code);
    const views = await getDb().select().from(dealViews).where(and(eq(dealViews.dealId, dealId), eq(dealViews.action, "export")));
    expect(views.length).toBeGreaterThan(0);
    await refused(exportDealPack(await ctxFor(A.nbfcAdmin), dealId), "NO_ACCESS", "NO_GRANT", "NO_PERMISSION");
  });

  it("lenders on a deal are asked for consent to a waiver on the record, and one refusal keeps the breach open", async () => {
    const d = await demoDeal("Lender waiver deal", { toRoom: true, toClosing: true, toMonitoring: true });
    const [alert] = await getDb().select().from(monitoringAlerts).where(and(eq(monitoringAlerts.dealId, d.id), eq(monitoringAlerts.kind, "covenant_breach"), eq(monitoringAlerts.status, "open")));
    const w = await requestWaiver(await ctxFor(A.portfolio), { alertId: alert!.id, reason: "Ask to waive a one-quarter DSCR dip after a factory shutdown (synthetic)" });
    const asked = await lenderWaivers(await ctxFor(A.bankCredit));
    expect(asked.find((x) => x.waiverId === w.id)).toMatchObject({ myDecision: "pending", status: "awaiting_lenders" });
    await refused(decideWaiver(await ctxFor(A.bankCredit), { waiverId: w.id, decision: "refuse" }), "REASON_REQUIRED");
    const viewer = await newUser(bankOrg, "lender_viewer", "Waiver Viewer");
    await refused(decideWaiver(viewer, { waiverId: w.id, decision: "consent" }), "NO_PERMISSION", "READ_ONLY");
    const r = await decideWaiver(await ctxFor(A.bankCredit), { waiverId: w.id, decision: "refuse", note: "Second dip this year; we want a cure plan first" });
    expect(r.status).toBe("refused");
    const [after] = await getDb().select().from(monitoringAlerts).where(eq(monitoringAlerts.id, alert!.id));
    expect(after!.status).toBe("open");
    await refused(decideWaiver(await ctxFor(A.bankCredit), { waiverId: w.id, decision: "consent" }), "DECIDED");
  }, 240_000);
});
