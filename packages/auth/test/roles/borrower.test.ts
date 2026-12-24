/**
 * Tester for a borrower (docs/review/ROLE_REVIEW.md section 8): control over its data, a clear
 * process, signatures only by the right person, and being told where it stands. Uses Precision
 * Castings' admin and finance users, Shakti Textiles as the other borrower, and a fresh borrower.
 */
import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { and, desc, eq } from "drizzle-orm";
import { borrowerDealRoom, borrowerFinance, decideLender, giveConsent, lenderDealRoom, myDataRequests, myGrievances, raiseDataRequest, raiseGrievance, readDocumentVersion, runGstPull, saveCompanyProfile, sendMandateLetter, signMandateLetter, signNda, transitionDeal, uploadDocument, withdrawConsent } from "@msme/core";
import { closeDb, dealLenders, devOutbox, getDb, lenders } from "@msme/db";
import { syntheticPdf } from "../../scripts/demo-onboarding";
import { A, CASTINGS, createDealFor, ctxFor, demoDeal, forceState, gap, newOrg, newUser, refused, show } from "./_fixtures";

afterAll(() => closeDb());

const root = new URL("../../../../", import.meta.url);
const file = (p: string) => readFileSync(new URL(p, root), "utf8");

describe("Borrower: its data, its signature, its deal", () => {
  it("no data pull happens without the company's consent, and withdrawing the consent stops pulls again", async () => {
    const org = await newOrg("borrower", "Consent Test Fabricators");
    const admin = await newUser(org, "borrower_admin", "Consent Admin");
    const analyst = await ctxFor(A.analyst);
    await saveCompanyProfile(admin, { legalName: "Consent Test Fabricators (synthetic)", constitution: "Partnership firm", pan: "AAAFC3003C", gstin: "27AAAFC3003C1Z5" });
    await refused(runGstPull(analyst, org), "NO_CONSENT");
    const c = await giveConsent(admin, { purpose: "gst_pull", confirm: true });
    await expect(runGstPull(analyst, org)).resolves.toBeDefined();
    await withdrawConsent(admin, (c as { id: string }).id);
    await refused(runGstPull(analyst, org), "NO_CONSENT");
  });

  it("only the borrower's admin, with a fresh second factor, can sign the mandate letter", async () => {
    const d = await createDealFor(A.rm, CASTINGS, "Borrower mandate signing");
    await forceState(d.id, "qualified");
    const letter = await sendMandateLetter(await ctxFor(A.rm), d.id);
    await refused(signMandateLetter(await ctxFor(A.accounts), { letterId: letter.id, fullName: "Accounts User", confirm: true }), "NO_PERMISSION", "NOT_SIGNATORY");
    await refused(signMandateLetter(await ctxFor(A.owner, { mfa: false }), { letterId: letter.id, fullName: "Owner", confirm: true }), "STEP_UP_REQUIRED");
    await expect(signMandateLetter(await ctxFor(A.owner), { letterId: letter.id, fullName: "Owner Signatory", confirm: true })).resolves.toBeDefined();
  });

  it("an uploaded file cannot be opened by anyone until it is virus-scanned", async () => {
    const d = await createDealFor(A.rm, CASTINGS, "Borrower scan gate");
    await forceState(d.id, "onboarding");
    const v = await uploadDocument(await ctxFor(A.owner), { dealId: d.id, requirementKey: "audited_financials", filename: "fy25.pdf", contentType: "application/pdf", bytes: syntheticPdf("FY25 accounts") }, { scanNow: false });
    await refused(readDocumentVersion(await ctxFor(A.owner), v.id), "NOT_SCANNED");
    await refused(readDocumentVersion(await ctxFor(A.analyst), v.id), "NOT_SCANNED");
  });

  it("the borrower approves which lenders see it, and another borrower cannot touch that list", async () => {
    const d = await demoDeal("Borrower lender list", { amountRupees: 20_000_000, toRoom: true });
    const [dl] = await getDb().select().from(dealLenders).where(eq(dealLenders.dealId, d.id));
    expect(dl!.status).not.toBe("proposed");
    const room = await borrowerDealRoom(await ctxFor(A.owner));
    expect(show(room.lenders)).toContain(dl!.id);
    await refused(decideLender(await ctxFor(A.textiles), { dealLenderId: dl!.id, decision: "exclude", note: "Not ours" }), "NOT_FOUND", "WRONG_ORG", "NO_PERMISSION");
    const other = await borrowerDealRoom(await ctxFor(A.textiles));
    expect(show(other)).not.toContain(dl!.id);
  }, 180_000);

  it("a declined borrower is told, with the date it can apply again", async () => {
    const d = await demoDeal("Borrower decline notice", { amountRupees: 20_000_000 });
    await transitionDeal(await ctxFor(A.head), { dealId: d.id, to: "declined", reason: "Security cover too thin for the tenor" });
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.owner)).orderBy(desc(devOutbox.createdAt)).limit(5);
    expect(show(mail)).toMatch(/apply again from \d{4}-\d{2}-\d{2}/);
  }, 120_000);

  it("a complaint gets a reference and a due date, and the borrower sees only its own", async () => {
    await raiseGrievance(await ctxFor(A.owner), { category: "fees", description: "The invoice shows GST twice on the same fee line (synthetic)." });
    const mine = await myGrievances(await ctxFor(A.owner));
    expect(show(mine)).toMatch(/GR-\d{6}-/);
    expect(show(await myGrievances(await ctxFor(A.textiles)))).not.toContain("GST twice");
  });

  it("the borrower's finance view shows only its own invoices", async () => {
    const theirs = await borrowerFinance(await ctxFor(A.textiles));
    expect(show(theirs)).not.toContain("Precision Castings");
  });

  gap("BOR-1", "a borrower can sign in with a one-time code sent to a mobile number", () => {
    expect(file("packages/auth/src/auth.ts")).toMatch(/phoneNumber\(/);
  });

  it("the borrower can see which lenders opened its files, and when", async () => {
    const d = await demoDeal("Borrower view log deal", { amountRupees: 20_000_000, toRoom: true });
    const [bank] = await getDb().select().from(lenders).where(eq(lenders.code, "LN-BANK1"));
    const [dl] = await getDb().select().from(dealLenders).where(and(eq(dealLenders.dealId, d.id), eq(dealLenders.lenderId, bank!.id)));
    await signNda(await ctxFor(A.bankAdmin), { dealLenderId: dl!.id, fullName: "Leela Lender", confirm: true });
    await lenderDealRoom(await ctxFor(A.bankCredit), d.id);
    const room = await borrowerDealRoom(await ctxFor(A.owner));
    const mine = room.views.filter((v) => v.dealId === d.id);
    expect(mine.some((v) => v.lender.startsWith("Demo Bank") && v.action === "open_room")).toBe(true);
    // Another borrower sees none of it.
    expect((await borrowerDealRoom(await ctxFor(A.textiles))).views.some((v) => v.dealId === d.id)).toBe(false);
  }, 180_000);

  gap("BOR-3", "the borrower portal is available in Hindi", () => {
    expect(() => file("apps/web/messages/hi.json")).not.toThrow();
  });

  it("a promoter, director or guarantor can ask to see, correct or erase their personal data, and only its own business sees the request", async () => {
    const req = await raiseDataRequest(await ctxFor(A.accounts), { kind: "erasure", details: "Our former director has left; please erase his personal details (synthetic)." });
    expect((await myDataRequests(await ctxFor(A.owner))).map((r) => r.id)).toContain(req.id);
    expect((await myDataRequests(await ctxFor(A.textiles))).map((r) => r.id)).not.toContain(req.id);
    await expect(raiseDataRequest(await ctxFor(A.owner), { kind: "erasure", details: "short" })).rejects.toThrow(/20 characters/);
  });

  it("a declined borrower is given a reason category it can act on, and the staff's own note stays internal", async () => {
    const d = await createDealFor(A.rm, CASTINGS, "Declined with reason");
    await transitionDeal(await ctxFor(A.rm), { dealId: d.id, to: "declined", reason: "Internal: promoter evasive on related-party sales", declineCategory: "thin_security" });
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.owner)).orderBy(desc(devOutbox.createdAt)).limit(5);
    const notice = mail.find((m) => (m.subject ?? "").includes(d.code));
    expect(notice?.body).toContain("Security cover too thin");
    expect(notice?.body).toContain("More collateral or a guarantee");
    expect(notice?.body).not.toContain("related-party");
  });
});
