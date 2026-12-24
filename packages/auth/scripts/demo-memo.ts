import { and, eq } from "drizzle-orm";
import { addClosingCondition, addStandardCovenants, confirmDisbursement, prepareLenderReport, raiseGrievance, submitPeriodFigures, addCollateral, allocate, acceptTermSheet, closeClosingCondition, completeTask, createDeal, decideLender, issueTermSheet, signNda, submitCommitment, DEFAULT_SECTIONS, loadPrincipal, runMatching, runScorecards, saveMemo, saveStatement, sendMandateLetter, sendTeasers, setDealTerms, shortlistLenders, signMandateLetter, transitionDeal, type RequestContext } from "@msme/core";
import { authUser, commitments, dealLenders, deals, getDb, lenders, organizations, tasks, workflowInstances } from "@msme/db";
import { completeDemoOnboarding } from "./demo-onboarding";

const WORKER: Record<string, string> = {
  relationship_manager: "rm@arranger.example.test",
  credit_analyst: "analyst@arranger.example.test",
  structuring_lead: "structuring@arranger.example.test",
  borrower_admin: "owner@castings.example.test",
  borrower_finance: "accounts@castings.example.test",
  portfolio_analyst: "portfolio@arranger.example.test",
  finance_ops: "finance@arranger.example.test",
};
const MOVER: Record<string, string> = { lead: "rm@arranger.example.test", qualified: "rm@arranger.example.test", mandated: "rm@arranger.example.test", onboarding: "rm@arranger.example.test", analysis: "analyst@arranger.example.test", diligence: "analyst@arranger.example.test", memo_draft: "analyst@arranger.example.test" };
const BORROWER = "Precision Castings Pvt Ltd (synthetic)";

// Synthetic accounts in rupees: revenue ₹60 crore, EBITDA ₹9 crore.
const FY25 = { revenue: 600_000_000, cogs: 420_000_000, employee_costs: 48_000_000, other_opex: 42_000_000, depreciation: 15_000_000, interest: 18_000_000, tax: 14_000_000, pat: 43_000_000, inventory: 90_000_000, receivables: 110_000_000, cash: 20_000_000, other_current_assets: 10_000_000, equity: 260_000_000, long_term_debt: 160_000_000, current_maturities: 30_000_000, short_term_debt: 80_000_000, payables: 70_000_000, other_current_liabilities: 15_000_000 };
const FY24 = { revenue: 520_000_000 };
const SECTIONS = DEFAULT_SECTIONS.map((s) =>
  s.key === "risks"
    ? { ...s, text: "Most sales go to two auto makers; the order book and a debt service reserve account cover the concentration. Scrap prices move with steel; the company passes most changes on within a quarter." }
    : s.key === "conditions"
      ? { ...s, text: "First charge over the factory land and building before disbursement; quarterly stock statements; no new borrowing without the lenders' consent; DSCR tested yearly." }
      : s,
);

/**
 * Two demo deals waiting for credit approval (synthetic), created once:
 * - Plant modernisation, ₹4 crore: within the credit head's limit.
 * - Foundry expansion, ₹7.5 crore: above the committee threshold, so the committee votes.
 */
export type DemoDeal = { name: string; amountRupees: number; collateral: number; toRoom?: boolean; toClosing?: boolean; toMonitoring?: boolean; demoExtras?: boolean };

const ctxOf = async (email: string): Promise<RequestContext> => {
  const [u] = await getDb().select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email));
  return { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "seed" } };
};

/**
 * Takes one synthetic deal for Precision Castings through the real services, every stage gate included:
 * to approval, then optionally into the deal room, to closing, and through disbursement into monitoring.
 */
export async function runDemoDeal(d: DemoDeal) {
  const db = getDb();
  const [b] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.name, BORROWER));
  if (!b) throw new Error(`${BORROWER} is not seeded`);
  const rm = await ctxOf("rm@arranger.example.test");
  const analyst = await ctxOf("analyst@arranger.example.test");
  const deal = await createDeal(rm, { name: d.name, borrowerOrgId: b.id, amountRupees: d.amountRupees, loanType: "Term loan" });
  for (const to of ["qualified", "mandated", "onboarding", "analysis", "diligence", "memo_draft", "in_approval"]) {
    const [wf] = await db.select().from(workflowInstances).where(eq(workflowInstances.entityId, deal.id));
    const state = wf!.state;
    if (state === "qualified") {
      const letter = await sendMandateLetter(rm, deal.id);
      await signMandateLetter(await ctxOf("owner@castings.example.test"), { letterId: letter.id, fullName: "Sample signatory", confirm: true });
    }
    if (state === "onboarding") await completeDemoOnboarding(deal.id, BORROWER);
    if (state === "analysis") {
      await saveStatement(analyst, { dealId: deal.id, fiscalYear: "FY2025", linesRupees: FY25 });
      await saveStatement(analyst, { dealId: deal.id, fiscalYear: "FY2024", linesRupees: FY24 });
      await setDealTerms(analyst, { dealId: deal.id, tenorMonths: 60, sector: "Castings and forgings" });
    }
    if (state === "diligence") {
      await addCollateral(analyst, { dealId: deal.id, securityType: "land_building", description: "Factory land and building, Pune (synthetic)", ownerName: "The company", marketValueRupees: d.collateral });
      await runScorecards(analyst, deal.id);
    }
    if (state === "memo_draft") await saveMemo(analyst, { dealId: deal.id, sections: SECTIONS });
    const open = await db.select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.workflowState, state), eq(tasks.status, "open"), eq(tasks.required, true)));
    for (const t of open) {
      const who = WORKER[t.assigneeRole];
      if (who) await completeTask(await ctxOf(who), { taskId: t.id, note: "Sample data" });
    }
    await transitionDeal(await ctxOf(MOVER[state]!), { dealId: deal.id, to });
  }
  if (d.toRoom) {
    // Approved, matched to Demo Bank, approved by the borrower, teaser and NDA sent: the bank's portal shows it.
    await transitionDeal(await ctxOf("head@arranger.example.test"), { dealId: deal.id, to: "approved", acknowledgeDeviations: true, reason: "Sample approval" });
    const s = await ctxOf("structuring@arranger.example.test");
    const [bank] = await db.select().from(lenders).where(eq(lenders.code, "LN-BANK1"));
    if (bank) {
      await runMatching(s, deal.id);
      await shortlistLenders(s, { dealId: deal.id, lenderIds: [bank.id] });
      const [dl] = await db.select().from(dealLenders).where(and(eq(dealLenders.dealId, deal.id), eq(dealLenders.lenderId, bank.id)));
      await decideLender(await ctxOf("owner@castings.example.test"), { dealLenderId: dl!.id, decision: "approve" });
      await sendTeasers(s, deal.id);
      if (d.toClosing) {
        // Demo Bank signs, commits the whole loan, is allocated; the borrower accepts the term sheet; the deal reaches closing.
        await signNda(await ctxOf("lender.admin@bank.example.test"), { dealLenderId: dl!.id, fullName: "Leela Lender", confirm: true });
        await submitCommitment(await ctxOf("lender.credit@bank.example.test"), { dealId: deal.id, amountRupees: d.amountRupees, ratePct: 10.75, tenorMonths: 60, status: "firm", conditions: "First charge over the paint shop equipment" });
        const [c] = await db.select().from(commitments).where(eq(commitments.dealId, deal.id));
        await allocate(s, { dealId: deal.id, allocations: [{ commitmentId: c!.id, amountRupees: d.amountRupees }] });
        const ts = await issueTermSheet(s, deal.id);
        await acceptTermSheet(await ctxOf("owner@castings.example.test"), { termSheetId: ts.id, fullName: "Sample signatory", confirm: true });
        for (const to of ["outreach", "lender_review", "term_sheet_signed", "closing"]) {
          const [wf] = await db.select().from(workflowInstances).where(eq(workflowInstances.entityId, deal.id));
          const open = await db.select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.workflowState, wf!.state), eq(tasks.status, "open"), eq(tasks.required, true)));
          for (const t of open) {
            const who = WORKER[t.assigneeRole];
            if (who) await completeTask(await ctxOf(who), { taskId: t.id, note: "Sample data" });
          }
          await transitionDeal(s, { dealId: deal.id, to });
        }
        const met = await addClosingCondition(s, { dealId: deal.id, title: "Charge over the paint shop equipment registered", ownerParty: "borrower" });
        await closeClosingCondition(s, { conditionId: met.id, status: "met", note: "Registration copy on file (synthetic)" });
        const ins = await addClosingCondition(s, { dealId: deal.id, title: "Insurance endorsed in the lender's favour", ownerParty: "borrower", dueOn: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10) });
        if (d.toMonitoring) {
          // Insurance in place, the bank confirms its disbursement (the fee invoice follows), and the loan moves to monitoring
          // with standard covenants. The borrower's two quarters: Q2 healthy, Q3 below the DSCR covenant (alert and watchlist).
          await closeClosingCondition(s, { conditionId: ins.id, status: "met", note: "Endorsement copy on file (synthetic)" });
          await confirmDisbursement(await ctxOf("lender.credit@bank.example.test"), { dealId: deal.id, amountRupees: d.amountRupees, disbursedOn: "2026-04-15", reference: "UTR-SYN-0001" });
          const pa = await ctxOf("portfolio@arranger.example.test");
          for (const [to, mover] of [["disbursed", s], ["monitoring", pa]] as const) {
            const [wf] = await db.select().from(workflowInstances).where(eq(workflowInstances.entityId, deal.id));
            const open = await db.select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.workflowState, wf!.state), eq(tasks.status, "open"), eq(tasks.required, true)));
            for (const t of open) {
              const who = WORKER[t.assigneeRole];
              if (who) await completeTask(await ctxOf(who), { taskId: t.id, note: "Sample data" });
            }
            await transitionDeal(mover, { dealId: deal.id, to });
          }
          await addStandardCovenants(pa, deal.id);
          const fin = await ctxOf("accounts@castings.example.test");
          await submitPeriodFigures(fin, { dealId: deal.id, period: "2026-Q2", figures: { revenue: "160000000", ebitda: "24000000", interest: "6500000", principal_due: "12500000", total_debt: "240000000", current_assets: "210000000", current_liabilities: "150000000" } });
          await submitPeriodFigures(fin, { dealId: deal.id, period: "2026-Q3", figures: { revenue: "130000000", ebitda: "15000000", interest: "6400000", principal_due: "12500000", total_debt: "235000000", current_assets: "190000000", current_liabilities: "150000000" }, note: "A large customer paused orders for six weeks (synthetic)." });
          if (d.demoExtras) await prepareLenderReport(pa, { dealId: deal.id, period: "2026-Q2", commentary: "Trading in line with plan; both covenants met with headroom (synthetic)." });
          if (d.demoExtras) await raiseGrievance(await ctxOf("owner@castings.example.test"), { category: "service", description: "We were not told the quarterly figures were due until the reminder arrived (synthetic sample complaint)." });
        }
      }
    }
  }
  return deal;
}

/** Demo deals (synthetic), created once each. */
export async function seedMemoDemo() {
  const db = getDb();
  const [b] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.name, BORROWER));
  if (!b) return { memoDeals: 0 };
  let made = 0;
  for (const d of [
    { name: "Plant modernisation (synthetic)", amountRupees: 40_000_000, collateral: 70_000_000 },
    { name: "Foundry expansion (synthetic)", amountRupees: 75_000_000, collateral: 110_000_000 },
    { name: "Press line upgrade (synthetic)", amountRupees: 30_000_000, collateral: 70_000_000, toRoom: true },
    { name: "Paint shop automation (synthetic)", amountRupees: 35_000_000, collateral: 80_000_000, toRoom: true, toClosing: true },
    { name: "CNC machining centre (synthetic)", amountRupees: 25_000_000, collateral: 60_000_000, toRoom: true, toClosing: true, toMonitoring: true, demoExtras: true },
  ] as DemoDeal[]) {
    const [exists] = await db.select({ id: deals.id }).from(deals).where(eq(deals.name, d.name));
    if (exists) continue;
    await runDemoDeal(d);
    made++;
  }
  return { memoDeals: made };
}
