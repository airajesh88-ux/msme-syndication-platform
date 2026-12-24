/**
 * Tester for the CEO (docs/review/ROLE_REVIEW.md section 1).
 * There is no executive role yet (X-1), so the CEO's view is tested with the read-only auditor
 * account and the credit head's MIS, the two closest seats.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as core from "@msme/core";
import { createDeal, kriDashboard, misView, proposeConfigChange } from "@msme/core";
import { closeDb, getDb, invoices, memoDecisions } from "@msme/db";
import { ROLES, seededPermissionsFor } from "@msme/authz";
import { A, CASTINGS, ctxFor, demoDeal, gap, orgId, refused } from "./_fixtures";

afterAll(() => closeDb());

let monitored: { id: string } = { id: "" };

beforeAll(async () => {
  monitored = await demoDeal("CEO funded deal", { toRoom: true, toClosing: true, toMonitoring: true });
}, 180_000);

describe("CEO: the business at a glance", () => {
  it("MIS shows the pipeline by stage, conversion, fees invoiced and received, time in stage and the live portfolio", async () => {
    const m = await misView(await ctxFor(A.head));
    expect(m.pipeline.find((p) => p.state === "monitoring")?.deals).toBeGreaterThanOrEqual(1);
    expect(m.reached.disbursed).toBeGreaterThanOrEqual(1);
    expect(BigInt(m.fees.invoiced)).toBeGreaterThan(0n);
    expect(m.timeInStage).toBeDefined();
    expect(m.portfolio.live).toBeGreaterThanOrEqual(1);
  });

  it("the fee on a funded deal equals the fee letter terms plus GST, and MIS includes it", async () => {
    const [inv] = await getDb().select().from(invoices).where(eq(invoices.dealId, monitored.id));
    expect(inv).toBeDefined();
    // Mandate letter fee 1% of ₹3 crore = ₹3,00,000, plus 18% GST.
    expect(BigInt(inv!.totalPaise)).toBe(35_400_000n);
    const m = await misView(await ctxFor(A.head));
    expect(BigInt(m.fees.invoiced)).toBeGreaterThanOrEqual(BigInt(inv!.totalPaise));
  });

  it("every approved credit carries a named decider and the memo version it approved", async () => {
    const rows = await getDb().select().from(memoDecisions).where(eq(memoDecisions.dealId, monitored.id));
    const approval = rows.find((r) => r.decision === "approve");
    expect(approval?.deciderId).toBeTruthy();
    expect(approval?.memoVersionId).toBeTruthy();
  });

  it("the read-only seat sees MIS and risk indicators but cannot start a deal or change policy", async () => {
    const auditor = await ctxFor(A.auditor);
    await expect(misView(auditor)).resolves.toBeDefined();
    await expect(kriDashboard(auditor)).resolves.toBeDefined();
    await refused(createDeal(auditor, { name: "Should not exist", borrowerOrgId: await orgId(CASTINGS), amountRupees: 10_000_000, loanType: "Term loan" }), "NO_PERMISSION", "READ_ONLY");
    await refused(proposeConfigChange(auditor, { key: "credit.doa_limits", value: {}, effectiveFrom: new Date(), reason: "CEO test" }), "NO_PERMISSION", "READ_ONLY");
  });

  it("a borrower, a lender and a partner cannot open MIS", async () => {
    for (const who of [A.owner, A.bankAdmin, A.partner]) await refused(misView(await ctxFor(who)), "NO_PERMISSION", "WRONG_ORG");
  });

  gap("X-1", "an executive role exists that sees MIS and risk indicators without the full audit log or any write", () => {
    const exec = Object.entries(ROLES).find(([key]) => /exec|ceo|management/.test(key));
    expect(exec).toBeDefined();
    const perms = seededPermissionsFor(exec![0] as never);
    expect(perms).toContain("mis.view");
    expect(perms).not.toContain("audit.read");
  });

  gap("CEO-1", "MIS gives an expected-fee forecast for the pipeline (amount × fee rate × stage likelihood)", async () => {
    const m = (await misView(await ctxFor(A.head))) as Record<string, unknown>;
    expect(m.forecast ?? m.expectedFees).toBeDefined();
  });

  gap("CEO-3", "MIS splits leads, conversion and fees by channel (direct, each referral partner)", async () => {
    const m = (await misView(await ctxFor(A.head))) as Record<string, unknown>;
    expect(m.byChannel ?? m.channels).toBeDefined();
  });

  gap("CEO-4", "MIS shows how much of the fee and placement depends on each lender", async () => {
    const m = (await misView(await ctxFor(A.head))) as Record<string, unknown>;
    expect(m.byLender ?? m.lenderConcentration).toBeDefined();
  });

  gap("CEO-2", "a dated board pack can be produced (pipeline, fees, portfolio, KRIs, exceptions, incidents)", () => {
    expect(typeof (core as Record<string, unknown>).boardPack).toBe("function");
  });
});
