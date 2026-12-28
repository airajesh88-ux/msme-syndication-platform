import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  addBankAccount,
  addClosingCondition,
  addPayee,
  approvePayout,
  bpsOf,
  closeClosingCondition,
  closingView,
  confirmBankAccountCallback,
  confirmDisbursement,
  lenderClosing,
  createDeal,
  createReferralPayout,
  exportPayoutBatch,
  loadPrincipal,
  nameMatchPct,
  readPayoutBatch,
  recordReceipt,
  rupees,
  runJob,
  sendMandateLetter,
  signMandateLetter,
  transitionDeal,
  type RequestContext,
} from "@msme/core";
import {
  authUser,
  closeDb,
  commitments,
  dealLenders,
  dealRoomGrants,
  exceptions,
  getDb,
  invoices,
  lenderAgreements,
  lenders,
  leads,
  memberships,
  organizations,
  payouts,
  reconBreaks,
  referralAgreements,
  referralPartners,
  workflowInstances,
} from "@msme/db";
import { ctxFor, dbError, orgId } from "./helpers";

afterAll(() => closeDb());

const stamp = Date.now();
const S = "structuring@arranger.example.test";
let dealId = "";
let lenderCtx: RequestContext;
let partnerOrg = "";
let F3: RequestContext;
let F4: RequestContext;

async function user(orgIdValue: string, role: string, label: string): Promise<RequestContext> {
  const db = getDb();
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: label, email: `${label.replace(/\W/g, "").toLowerCase()}-${stamp}-${Math.floor(Math.random() * 1e6)}@fin.example.test` }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: orgIdValue, roleKey: role });
  return { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "t", ip: "10.1.1.1" } };
}

beforeAll(async () => {
  const db = getDb();
  // Borrower with a signed mandate letter on a ₹5 crore deal.
  const [b] = await db.insert(organizations).values({ type: "borrower", name: `Finance Castings ${stamp} (synthetic)`, isSynthetic: true }).returning();
  const admin = await user(b!.id, "borrower_admin", "Fin Admin");
  const d = await createDeal(await ctxFor("rm@arranger.example.test"), { name: "Finance test loan", borrowerOrgId: b!.id, amountRupees: 50_000_000, loanType: "Term loan" });
  dealId = d.id;
  await db.update(workflowInstances).set({ state: "qualified" }).where(eq(workflowInstances.entityId, dealId));
  const letter = await sendMandateLetter(await ctxFor("rm@arranger.example.test"), dealId);
  await signMandateLetter(admin, { letterId: letter.id, fullName: "Fin Admin", confirm: true });
  await db.update(workflowInstances).set({ state: "closing" }).where(eq(workflowInstances.entityId, dealId));
  // One lender in the room with the whole loan allocated.
  const [lo] = await db.insert(organizations).values({ type: "lender", name: `Finance Lender ${stamp}`, isSynthetic: true }).returning();
  const [l] = await db.insert(lenders).values({ orgId: lo!.id, code: `LN-F${Math.floor(Math.random() * 1e7)}`, lenderType: "bank", feeBps: 50, status: "active", kybStatus: "verified" }).returning();
  await db.insert(lenderAgreements).values({ lenderId: l!.id, orgId: lo!.id, docVersion: 1, feeBps: 50, nonCircumventionMonths: 24, body: "t", sha256: "t", status: "signed", signedAt: new Date() });
  lenderCtx = await user(lo!.id, "lender_credit", "Fin Lender");
  await db.insert(dealLenders).values({ dealId, lenderId: l!.id, lenderOrgId: lo!.id, status: "nda_signed", addedBy: lenderCtx.principal.userId });
  await db.insert(dealRoomGrants).values({ dealId, lenderOrgId: lo!.id, expiresAt: new Date(Date.now() + 86_400_000) });
  await db.insert(commitments).values({ dealId, lenderId: l!.id, lenderOrgId: lo!.id, amountPaise: 5_000_000_000n, rateBps: 1100, tenorMonths: 60, status: "firm", allocatedPaise: 5_000_000_000n, submittedBy: lenderCtx.principal.userId });
  // The deal came from a referral partner with an accepted agreement (fee 0.25%).
  const [po] = await db.insert(organizations).values({ type: "partner", name: `Finance Partner CA ${stamp} (synthetic)`, isSynthetic: true }).returning();
  partnerOrg = po!.id;
  const [rp] = await db.insert(referralPartners).values({ orgId: po!.id, code: `RP-F${stamp % 100000}`, feeBps: 25, status: "active", kycStatus: "verified" }).returning();
  await db.insert(referralAgreements).values({ partnerId: rp!.id, orgId: po!.id, docVersion: 1, feeBps: 25, body: "t", sha256: "t", status: "accepted", acceptedAt: new Date() });
  await db.insert(leads).values({ code: `LD-F${stamp % 100000}`, companyName: "Finance Castings", contactName: "X", sector: "Castings and forgings", turnoverBand: "₹25–100 crore", requestedAmountPaise: 5_000_000_000n, source: "partner", partnerId: rp!.id, partnerOrgId: po!.id, status: "converted", dealId });
  const platform = await orgId("Arranger Platform (demo)");
  F3 = await user(platform, "finance_ops", "Finance Three");
  F4 = await user(platform, "finance_ops", "Finance Four");
});

describe("money helpers", () => {
  it("rounds basis points half up to the paisa and matches names word by word", () => {
    expect(bpsOf(50_000_000n, 1800)).toBe(9_000_000n);
    expect(bpsOf(333n, 1800)).toBe(60n); // 59.94 → 60
    expect(rupees(59_000_000n)).toBe("590000.00");
    expect(nameMatchPct("Demo CA Associates (synthetic)", "DEMO CA ASSOCIATES")).toBe(100);
    expect(nameMatchPct("Demo CA Associates", "UNRELATED TRADERS")).toBe(0);
  });
});

describe("closing, disbursement and the fee invoice", () => {
  it("tracks conditions, takes each lender's confirmation, and raises the invoice on the fee letter's terms", async () => {
    const s = await ctxFor(S);
    const c = await addClosingCondition(s, { dealId, title: "Charge over factory land registered", ownerParty: "borrower", dueOn: "2027-01-15" });
    await expect(transitionDeal(s, { dealId, to: "disbursed" })).rejects.toMatchObject({ code: "CONDITIONS_OPEN" });
    await expect(closeClosingCondition(s, { conditionId: c.id, status: "waived", note: "short" })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await closeClosingCondition(s, { conditionId: c.id, status: "met", note: "CERSAI search attached" });
    await expect(transitionDeal(s, { dealId, to: "disbursed" })).rejects.toMatchObject({ code: "NOT_DISBURSED" });
    await expect(confirmDisbursement(lenderCtx, { dealId, amountRupees: 40_000_000, disbursedOn: "2026-12-20", reference: "UTR-0001" })).rejects.toMatchObject({ code: "AMOUNT_MISMATCH" });
    await expect(confirmDisbursement(lenderCtx, { dealId, amountRupees: 50_000_000, disbursedOn: "2099-01-01", reference: "UTR-0001" })).rejects.toMatchObject({ code: "BAD_DATE" });
    expect((await lenderClosing(lenderCtx, dealId)).state).toBe("closing"); // the lender's page shows the confirm form
    const r = await confirmDisbursement(lenderCtx, { dealId, amountRupees: 50_000_000, disbursedOn: "2026-12-20", reference: "UTR-0001" });
    expect(r.invoiceNo).toMatch(/^INV-\d{4}-\d{4}$/);
    await expect(confirmDisbursement(lenderCtx, { dealId, amountRupees: 50_000_000, disbursedOn: "2026-12-20", reference: "UTR-0002" })).rejects.toMatchObject({ code: "ALREADY_CONFIRMED" });
    // The invoice equals the mandate letter: 1% of ₹5 crore plus 18% GST.
    const [inv] = await getDb().select().from(invoices).where(eq(invoices.dealId, dealId));
    expect(inv).toMatchObject({ basePaise: 50_000_000n, gstPaise: 9_000_000n, totalPaise: 59_000_000n, feeBps: 100, gstRateBps: 1800 });
    expect(await dbError(getDb().update(invoices).set({ totalPaise: 1n, basePaise: 1n, gstPaise: 0n }).where(eq(invoices.id, inv!.id)))).toMatch(/cannot be changed/);
    await transitionDeal(s, { dealId, to: "disbursed" });
    const v = await closingView(s, dealId);
    expect(v.pending).toHaveLength(0);
    expect(v.invoice!.invoiceNo).toBe(r.invoiceNo);
  });

  it("the reconciliation flags a missing receipt once the invoice is overdue, and clears when it is paid", async () => {
    const [inv] = await getDb().select().from(invoices).where(eq(invoices.dealId, dealId));
    await getDb().update(invoices).set({ dueOn: "2026-01-01" }).where(eq(invoices.id, inv!.id)); // make it overdue
    const f = await ctxFor("finance@arranger.example.test");
    await recordReceipt(f, { invoiceId: inv!.id, amountRupees: 300_000, receivedOn: "2026-12-22", reference: "NEFT-111" });
    expect((await runJob("finance.reconcile")).status).toBe("succeeded");
    const open = await getDb().select().from(reconBreaks).where(and(eq(reconBreaks.dealId, dealId), eq(reconBreaks.status, "open")));
    expect(open.map((b) => b.code)).toEqual(["MISSING_RECEIPT"]);
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.id, open[0]!.exceptionId!));
    expect(ex).toMatchObject({ controlCode: "REC-02", ownerRole: "finance_ops", status: "open" });
    const paid = await recordReceipt(f, { invoiceId: inv!.id, amountRupees: 290_000, receivedOn: "2026-12-23", reference: "NEFT-112" });
    expect(paid.paid).toBe(true);
    await runJob("finance.reconcile");
    const still = await getDb().select().from(reconBreaks).where(and(eq(reconBreaks.dealId, dealId), eq(reconBreaks.status, "open")));
    expect(still).toHaveLength(0);
  });
});

describe("deals against mandates (REC-01)", () => {
  it("flags a deal past Mandated with no signed mandate letter", async () => {
    const [b] = await getDb().insert(organizations).values({ type: "borrower", name: `No Mandate Works ${Date.now()} (synthetic)`, isSynthetic: true }).returning();
    const d = await createDeal(await ctxFor("rm@arranger.example.test"), { name: "Skipped mandate", borrowerOrgId: b!.id, amountRupees: 20_000_000, loanType: "Term loan" });
    await getDb().update(workflowInstances).set({ state: "analysis" }).where(eq(workflowInstances.entityId, d.id)); // as if the gate had been bypassed
    await runJob("finance.reconcile");
    const [br] = await getDb().select().from(reconBreaks).where(and(eq(reconBreaks.dealId, d.id), eq(reconBreaks.status, "open")));
    expect(br).toMatchObject({ kind: "deal_mandate", code: "MISSING_MANDATE" });
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.id, br!.exceptionId!));
    expect(ex!.controlCode).toBe("REC-01");
  });
});

describe("bank accounts and referral payouts", () => {
  it("needs a penny-drop name match and a second person's call-back; payouts need checkers who neither made them nor added the account", async () => {
    const f1 = await ctxFor("finance@arranger.example.test");
    const f2 = await ctxFor("finance2@arranger.example.test");
    await expect(createReferralPayout(F3, { dealId })).rejects.toMatchObject({ code: "NO_PAYEE" });
    const payee = await addPayee(f1, { orgId: partnerOrg, name: "Finance Partner CA" });
    const wrong = await addBankAccount(f1, { payeeId: payee.id, holderName: "Finance Partner CA", accountNumber: "123456780000", ifsc: "HDFC0001234" });
    expect(wrong).toMatchObject({ status: "name_mismatch", nameAtBank: "UNRELATED TRADERS" });
    await expect(addBankAccount(f1, { payeeId: payee.id, holderName: "Finance Partner CA", accountNumber: "12AB", ifsc: "HDFC0001234" })).rejects.toBeTruthy();
    const ok = await addBankAccount(f1, { payeeId: payee.id, holderName: "Finance Partner CA", accountNumber: "123456781234", ifsc: "HDFC0001234" });
    expect(ok.status).toBe("penny_verified");
    await expect(createReferralPayout(F3, { dealId })).rejects.toMatchObject({ code: "NO_ACCOUNT" });
    await expect(confirmBankAccountCallback(f1, { bankAccountId: ok.id, note: "Called the partner on file" })).rejects.toMatchObject({ code: "SOD" });
    await expect(confirmBankAccountCallback(f2, { bankAccountId: wrong.id, note: "Called the partner on file" })).rejects.toMatchObject({ code: "NOT_VERIFIED" });
    await confirmBankAccountCallback(f2, { bankAccountId: ok.id, note: "Called the partner's office number on file; confirmed" });

    // Maker: finance three. 0.25% of ₹5 crore = ₹1,25,000; tax deducted 2% = ₹2,500.
    const p = await createReferralPayout(F3, { dealId });
    expect(p).toMatchObject({ grossPaise: 12_500_000n, tdsPaise: 250_000n, netPaise: 12_250_000n, approvalsNeeded: 2 });
    await expect(createReferralPayout(F3, { dealId })).rejects.toMatchObject({ code: "NOT_DUE" });
    await expect(approvePayout(F3, { payoutId: p.id })).rejects.toMatchObject({ code: "SOD", rule: "SOD-3b" });
    await expect(approvePayout(f1, { payoutId: p.id })).rejects.toMatchObject({ code: "SOD", rule: "SOD-3" });
    await expect(approvePayout(await ctxFor("finance2@arranger.example.test", { mfa: false }), { payoutId: p.id })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(await approvePayout(f2, { payoutId: p.id })).toMatchObject({ status: "pending_approval", approvals: 1, needed: 2 });
    await expect(approvePayout(f2, { payoutId: p.id })).rejects.toMatchObject({ code: "ALREADY_APPROVED" });
    // The database refuses a maker's approval written directly, too.
    expect(await dbError(getDb().update(payouts).set({ approvals: [{ userId: F3.principal.userId, at: "x", note: null }] }).where(eq(payouts.id, p.id)))).toMatch(/payout_checker_not_maker/);
    expect(await approvePayout(F4, { payoutId: p.id })).toMatchObject({ status: "approved" });

    // Two exports at the same moment (a double click): one file, and the other is told there is nothing to export.
    const both = await Promise.allSettled([exportPayoutBatch(f2), exportPayoutBatch(f2)]);
    const made = both.filter((r) => r.status === "fulfilled");
    expect(made).toHaveLength(1);
    expect((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "NONE" });
    const batch = (made[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof exportPayoutBatch>>>).value;
    expect(batch.count).toBeGreaterThanOrEqual(1);
    const file = await readPayoutBatch(f2, batch.id);
    const csv = new TextDecoder().decode(file.bytes);
    expect(csv).toContain("123456781234,HDFC0001234,122500.00");
    const [after] = await getDb().select().from(payouts).where(eq(payouts.id, p.id));
    expect(after!.status).toBe("exported");
    await runJob("finance.reconcile");
    const breaks = await getDb().select().from(reconBreaks).where(and(eq(reconBreaks.dealId, dealId), eq(reconBreaks.kind, "referral_payouts"), eq(reconBreaks.status, "open")));
    expect(breaks).toHaveLength(0);
  });
});
