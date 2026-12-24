/**
 * Tester for a lender (docs/review/ROLE_REVIEW.md section 7): sees only what it should, when it
 * should; every view is on the record; fair treatment against other lenders. Uses Demo Bank's
 * admin and credit users, a read-only viewer, and Demo NBFC as the outsider.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import * as core from "@msme/core";
import { answerQuestion, askQuestion, downloadRoomItem, lenderDealRoom, lenderOpportunities, releaseAnswer, shareInRoom, signNda, submitCommitment } from "@msme/core";
import { closeDb, commitments, dealLenders, dealQuestions, dealViews, devOutbox, documents, getDb, lenders } from "@msme/db";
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

  gap("LEN-2", "the lender can export the deal pack in a structured format for its own systems", () => {
    const c = core as Record<string, unknown>;
    expect(typeof (c.exportDealPack ?? c.lenderDealExport)).toBe("function");
  });

  gap("LEN-4", "lenders on a deal can be asked for, and give, consent to a waiver on the record", () => {
    const c = core as Record<string, unknown>;
    expect(typeof (c.requestLenderConsent ?? c.waiveCovenant)).toBe("function");
  });
});
