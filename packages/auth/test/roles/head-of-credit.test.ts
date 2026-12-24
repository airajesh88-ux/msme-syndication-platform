/**
 * Tester for the Head of Credit and Underwriting (docs/review/ROLE_REVIEW.md section 6): policy
 * enforced by the system, numbers that tie to sources, delegated limits, committee, and changes
 * after approval. Uses the credit head, credit officer, analyst and committee seats.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as core from "@msme/core";
import { allocate, issueTermSheet, openCommittee, saveMemo, signNda, submitCommitment, transitionDeal } from "@msme/core";
import { closeDb, commitments, dealLenders, deals, getDb, lenders, memoDecisions, organizations, scores } from "@msme/db";
import { A, ctxFor, demoDeal, forceState, gap, refused, stateOf } from "./_fixtures";

afterAll(() => closeDb());

let inApproval: { id: string };
let bigDeal: { id: string };

beforeAll(async () => {
  inApproval = await demoDeal("Credit limit deal", { amountRupees: 30_000_000 });
  bigDeal = await demoDeal("Credit committee deal", { amountRupees: 75_000_000, collateral: 150_000_000 });
}, 240_000);

describe("Head of Credit: policy, limits and the decision record", () => {
  it("the demo deal reached approval only with a verified memo and a locked scorecard version", async () => {
    expect(await stateOf(inApproval.id)).toBe("in_approval");
    const s = await getDb().select().from(scores).where(eq(scores.dealId, inApproval.id));
    expect(s.length).toBeGreaterThan(0);
    expect(s.every((r) => r.configVersionNo !== null)).toBe(true);
  });

  it("a credit officer cannot approve above their delegated limit", async () => {
    await refused(transitionDeal(await ctxFor(A.officer), { dealId: inApproval.id, to: "approved", acknowledgeDeviations: true, reason: "Within appetite" }), "OVER_LIMIT");
  });

  it("the approver must acknowledge the memo's deviations from policy before approving", async () => {
    await refused(transitionDeal(await ctxFor(A.head), { dealId: inApproval.id, to: "approved", reason: "Approve" }), "DEVIATIONS_NOT_ACKNOWLEDGED");
  });

  it("the credit head approves within limit, and the decision records who, which memo version and the deviations acknowledged", async () => {
    await transitionDeal(await ctxFor(A.head), { dealId: inApproval.id, to: "approved", acknowledgeDeviations: true, reason: "Strong cover and order book" });
    const [dec] = await getDb().select().from(memoDecisions).where(and(eq(memoDecisions.dealId, inApproval.id), eq(memoDecisions.decision, "approve")));
    expect(dec).toMatchObject({ via: "delegated" });
    expect(dec!.memoVersionId).toBeTruthy();
    expect(dec!.pdfAttachmentId).toBeTruthy();
  });

  it("a deal above the committee threshold cannot be approved by one person", async () => {
    await refused(transitionDeal(await ctxFor(A.head), { dealId: bigDeal.id, to: "approved", acknowledgeDeviations: true, reason: "Approve alone" }), "COMMITTEE_REQUIRED", "OVER_LIMIT");
    await refused(openCommittee(await ctxFor(A.analyst), bigDeal.id), "NO_PERMISSION");
    await expect(openCommittee(await ctxFor(A.head), bigDeal.id)).resolves.toBeDefined();
  });

  it("a memo with a figure that does not match the data cannot go to approval", async () => {
    const d = await demoDeal("Credit memo check", { amountRupees: 20_000_000 });
    await forceState(d.id, "memo_draft");
    const bad = await saveMemo(await ctxFor(A.analyst), { dealId: d.id, sections: [{ key: "debt", title: "Debt", text: "DSCR with the loan is 9.9, far above policy." }] as never });
    expect(bad.memo.verified).toBe(false);
    await refused(transitionDeal(await ctxFor(A.analyst), { dealId: d.id, to: "in_approval" }), "MEMO_NOT_VERIFIED", "MEMO_MISSING");
  }, 120_000);

  gap("CR-6", "a term sheet on a longer tenor than credit approved is refused until credit re-approves", async () => {
    const d = await demoDeal("Credit tenor drift", { amountRupees: 25_000_000, toRoom: true });
    const db = getDb();
    const [bank] = await db.select().from(lenders).where(eq(lenders.code, "LN-BANK1"));
    const [dl] = await db.select().from(dealLenders).where(and(eq(dealLenders.dealId, d.id), eq(dealLenders.lenderId, bank!.id)));
    await signNda(await ctxFor(A.bankAdmin), { dealLenderId: dl!.id, fullName: "Leela Lender", confirm: true });
    await submitCommitment(await ctxFor(A.bankCredit), { dealId: d.id, amountRupees: 25_000_000, ratePct: 11, tenorMonths: 120, status: "firm", conditions: "Personal guarantee of both promoters" });
    const [c] = await db.select().from(commitments).where(eq(commitments.dealId, d.id));
    await allocate(await ctxFor(A.structuring), { dealId: d.id, allocations: [{ commitmentId: c!.id, amountRupees: 25_000_000 }] });
    const [deal] = await db.select().from(deals).where(eq(deals.id, d.id));
    expect(deal!.tenorMonths).toBe(60);
    await refused(issueTermSheet(await ctxFor(A.structuring), d.id), "TERMS_CHANGED", "CREDIT_REAPPROVAL");
  }, 180_000);

  gap("CR-1", "borrowers can be linked into a promoter group, so exposure is added up across the group", async () => {
    const [o] = await getDb().select().from(organizations).limit(1);
    expect(o).toHaveProperty("groupId");
  });

  gap("CR-2", "the approved memo and term sheet carry a repayment schedule", () => {
    const c = core as Record<string, unknown>;
    expect(typeof (c.repaymentSchedule ?? c.buildSchedule)).toBe("function");
  });

  gap("CR-7", "a covenant breach can be waived with the lenders' consent, on the record", () => {
    const c = core as Record<string, unknown>;
    expect(typeof (c.waiveCovenant ?? c.requestWaiver)).toBe("function");
  });
});
