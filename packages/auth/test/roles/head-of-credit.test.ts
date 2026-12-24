/**
 * Tester for the Head of Credit and Underwriting (docs/review/ROLE_REVIEW.md section 6): policy
 * enforced by the system, numbers that tie to sources, delegated limits, committee, and changes
 * after approval. Uses the credit head, credit officer, analyst and committee seats.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { allocate, approveTermChanges, dealWaivers, decideWaiver, groupExposure, issueTermSheet, memoView, openCommittee, repaymentSchedule, requestWaiver, saveMemo, setBorrowerGroup, signNda, submitCommitment, termsChangeView, transitionDeal } from "@msme/core";
import { closeDb, commitments, dealLenders, deals, getDb, lenders, memoDecisions, monitoringAlerts, scores } from "@msme/db";
import { A, CASTINGS, ctxFor, demoDeal, forceState, orgId, refused, stateOf } from "./_fixtures";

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

  it("a term sheet on a longer tenor than credit approved is refused until credit signs off the change", async () => {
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
    await refused(issueTermSheet(await ctxFor(A.structuring), d.id), "TERMS_CHANGED");
    await refused(approveTermChanges(await ctxFor(A.structuring), { dealId: d.id, note: "Structuring cannot sign this off" }), "NO_PERMISSION");
    await approveTermChanges(await ctxFor(A.head), { dealId: d.id, note: "Ten-year tenor acceptable given the asset life and guarantees" });
    const view = await termsChangeView(await ctxFor(A.head), d.id);
    expect(view.signedOff).toBe(true);
    await expect(issueTermSheet(await ctxFor(A.structuring), d.id)).resolves.toBeDefined();
  }, 180_000);

  it("borrowers can be linked into a promoter group, and exposure is added up across the group", async () => {
    const analyst = await ctxFor(A.analyst);
    const castings = await orgId(CASTINGS);
    const textiles = await orgId("Shakti Textiles (synthetic)");
    await setBorrowerGroup(analyst, { orgId: castings, groupName: "Sharma family group (synthetic)" });
    await setBorrowerGroup(analyst, { orgId: textiles, groupName: "SHARMA FAMILY GROUP (synthetic)" });
    const alone = await groupExposure(analyst, textiles);
    expect(alone.group?.name).toBe("Sharma family group (synthetic)");
    expect(alone.members.map((m) => m.id).sort()).toEqual([castings, textiles].sort());
    const sum = alone.members.reduce((t, m) => t + m.amountPaise, 0n);
    expect(alone.totalPaise).toBe(sum);
    expect(alone.totalPaise).toBeGreaterThan(0n);
    await refused(setBorrowerGroup(await ctxFor(A.rm), { orgId: castings, groupName: "RM cannot" }), "NO_PERMISSION");
    await setBorrowerGroup(analyst, { orgId: textiles, groupName: "" });
    expect((await groupExposure(analyst, textiles)).group).toBeNull();
  });

  it("the memo carries a repayment schedule in whole paise, matching a hand-worked example", async () => {
    // ₹12 lakh at 12% over 12 months, equal principal: ₹1 lakh a month, interest ₹78,000 in total.
    const s = repaymentSchedule({ amountPaise: 120_000_000n, rateBps: 1200, tenorMonths: 12 });
    expect(s.rows).toHaveLength(12);
    expect(s.rows[0]).toMatchObject({ principalPaise: 10_000_000n, interestPaise: 1_200_000n, instalmentPaise: 11_200_000n });
    expect(s.totals).toEqual({ principalPaise: 120_000_000n, interestPaise: 7_800_000n });
    expect(s.rows.at(-1)!.closingPaise).toBe(0n);
    // A remainder that does not divide evenly goes into the last instalment.
    const odd = repaymentSchedule({ amountPaise: 100n, rateBps: 0, tenorMonths: 3 });
    expect(odd.rows.map((r) => r.principalPaise)).toEqual([33n, 33n, 34n]);
    const m = await memoView(await ctxFor(A.head), inApproval.id);
    expect(m.schedule?.tenorMonths).toBe(60);
    expect(m.schedule!.years).toHaveLength(5);
  });

  it("a covenant breach can be waived with the lenders' consent, on the record", async () => {
    const d = await demoDeal("Credit waiver deal", { toRoom: true, toClosing: true, toMonitoring: true });
    const [alert] = await getDb().select().from(monitoringAlerts).where(and(eq(monitoringAlerts.dealId, d.id), eq(monitoringAlerts.kind, "covenant_breach"), eq(monitoringAlerts.status, "open")));
    expect(alert).toBeDefined();
    const reason = "DSCR dipped in one quarter after a one-off repair; next quarter's order book restores it (synthetic)";
    await refused(requestWaiver(await ctxFor(A.structuring), { alertId: alert!.id, reason }), "NO_PERMISSION");
    const w = await requestWaiver(await ctxFor(A.portfolio), { alertId: alert!.id, reason });
    await refused(requestWaiver(await ctxFor(A.portfolio), { alertId: alert!.id, reason }), "ALREADY_REQUESTED");
    await refused(decideWaiver(await ctxFor(A.nbfcAdmin), { waiverId: w.id, decision: "consent" }), "NOT_FOUND");
    const r = await decideWaiver(await ctxFor(A.bankCredit), { waiverId: w.id, decision: "consent", note: "Consent given for this quarter only" });
    expect(r.status).toBe("approved");
    const [after] = await getDb().select().from(monitoringAlerts).where(eq(monitoringAlerts.id, alert!.id));
    expect(after!.status).toBe("closed");
    expect(after!.closedNote).toMatch(/Waived with the consent of all 1 funding lender/);
    const ws = await dealWaivers(await ctxFor(A.head), d.id);
    expect(ws[0]!.answers[0]).toMatchObject({ decision: "consent" });
  }, 240_000);
});
