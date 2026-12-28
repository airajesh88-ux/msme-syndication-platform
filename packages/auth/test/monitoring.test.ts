import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  addStandardCovenants,
  closeAlert,
  complianceView,
  consentRegisterCsv,
  createDeal,
  escalateGrievancesTx,
  lastQuarter,
  lenderPortfolio,
  loadPrincipal,
  metricsFrom,
  rawMetricsFrom,
  misView,
  mockScreen,
  monitoringRunTx,
  monitoringView,
  myGrievances,
  prepareLenderReport,
  raiseGrievance,
  releaseLenderReport,
  reviewScreening,
  screenBorrower,
  setWatchlist,
  submitPeriodFigures,
  updateGrievance,
  type RequestContext,
} from "@msme/core";
import {
  authUser,
  borrowerSubmissions,
  closeDb,
  covenants,
  covenantTests,
  dealLenders,
  disbursements,
  exceptions,
  getDb,
  grievances,
  lenderAgreements,
  lenderReports,
  lenders,
  memberships,
  monitoringAlerts,
  organizations,
  persons,
  screenings,
  SYSTEM_CONTEXT,
  tasks,
  watchlist,
  withTenant,
  workflowInstances,
} from "@msme/db";
import { ctxFor, dbError } from "./helpers";

afterAll(() => closeDb());

const stamp = Date.now();
let dealId = "";
let borrowerOrg = "";
let borrower: RequestContext;
let lender: RequestContext;
let otherLender: RequestContext;

async function user(org: string, role: string, label: string): Promise<RequestContext> {
  const db = getDb();
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: label, email: `${label.replace(/\W/g, "").toLowerCase()}-${stamp}-${Math.floor(Math.random() * 1e6)}@mon.example.test` }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: org, roleKey: role });
  return { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "t" } };
}
async function lenderOrg(name: string) {
  const db = getDb();
  const [o] = await db.insert(organizations).values({ type: "lender", name, isSynthetic: true }).returning();
  const [l] = await db.insert(lenders).values({ orgId: o!.id, code: `LN-M${Math.floor(Math.random() * 1e7)}`, lenderType: "bank", feeBps: 50, status: "active", kybStatus: "verified" }).returning();
  await db.insert(lenderAgreements).values({ lenderId: l!.id, orgId: o!.id, docVersion: 1, feeBps: 50, nonCircumventionMonths: 24, body: "t", sha256: "t", status: "signed", signedAt: new Date() });
  return { org: o!.id, lender: l! };
}

beforeAll(async () => {
  const db = getDb();
  const [b] = await db.insert(organizations).values({ type: "borrower", name: `Monitor Forge ${stamp} (synthetic)`, isSynthetic: true }).returning();
  borrowerOrg = b!.id;
  borrower = await user(b!.id, "borrower_finance", "Mon Finance");
  const d = await createDeal(await ctxFor("rm@arranger.example.test"), { name: "Monitored loan", borrowerOrgId: b!.id, amountRupees: 30_000_000, loanType: "Term loan" });
  dealId = d.id;
  await db.update(workflowInstances).set({ state: "monitoring" }).where(eq(workflowInstances.entityId, dealId));
  const funded = await lenderOrg(`Monitor Bank ${stamp}`);
  lender = await user(funded.org, "lender_credit", "Mon Lender");
  await db.insert(dealLenders).values({ dealId, lenderId: funded.lender.id, lenderOrgId: funded.org, status: "nda_signed", addedBy: lender.principal.userId });
  await db.insert(disbursements).values({ dealId, lenderId: funded.lender.id, lenderOrgId: funded.org, amountPaise: 3_000_000_000n, disbursedOn: "2026-06-30", reference: "UTR-M-1", confirmedBy: lender.principal.userId });
  const other = await lenderOrg(`Monitor Other ${stamp}`);
  otherLender = await user(other.org, "lender_credit", "Mon Other");
});

describe("covenant metrics", () => {
  it("works out quarterly metrics and the last completed quarter", () => {
    expect(metricsFrom({ ebitda: "100", interest: "40", principal_due: "60", total_debt: "1000", current_assets: "300", current_liabilities: "200", outside_liabilities: "600", net_worth: "400" })).toEqual({ dscr: 1, debt_to_ebitda: 2.5, current_ratio: 1.5, tol_tnw: 1.5, interest_cover: 2.5 });
    expect(metricsFrom({ ebitda: "100" }).dscr).toBeNull();
    expect(lastQuarter(new Date("2026-12-24T00:00:00Z"), 45)).toEqual({ period: "2026-Q3", dueOn: "2026-11-14" });
    expect(lastQuarter(new Date("2027-02-10T00:00:00Z"), 45)).toEqual({ period: "2026-Q4", dueOn: "2027-02-14" });
    // The quarter turns at midnight in India: 1 January 00:30 IST is still 31 December in UTC.
    expect(lastQuarter(new Date("2026-12-31T19:00:00Z"), 45).period).toBe("2026-Q4");
  });

  it("tests unrounded values and treats loss-making or negative net worth as a breach of leverage limits", () => {
    // DSCR 1.245 shows as 1.25 but is below a minimum of 1.25.
    expect(rawMetricsFrom({ ebitda: "1245", interest: "500", principal_due: "500" }).dscr).toBeCloseTo(1.245);
    expect(metricsFrom({ ebitda: "1245", interest: "500", principal_due: "500" }).dscr).toBe(1.25);
    // Negative or zero EBITDA, or negative net worth, has no meaningful leverage: it can never pass a maximum.
    expect(rawMetricsFrom({ ebitda: "-50", total_debt: "1000" }).debt_to_ebitda).toBe(Infinity);
    expect(rawMetricsFrom({ ebitda: "0", total_debt: "1000" }).debt_to_ebitda).toBe(Infinity);
    expect(rawMetricsFrom({ outside_liabilities: "600", net_worth: "-10" }).tol_tnw).toBe(Infinity);
    expect(rawMetricsFrom({ ebitda: "-50", total_debt: "0" }).debt_to_ebitda).toBeNull();
  });
});

describe("monitoring (M12 acceptance)", () => {
  it("a breach in the borrower's figures raises an alert at once, puts the deal on the watchlist, and is shared with the funding lender only", async () => {
    const pa = await ctxFor("portfolio@arranger.example.test");
    expect(await addStandardCovenants(pa, dealId)).toEqual({ added: 2 });
    const r = await submitPeriodFigures(borrower, { dealId, period: "2026-Q2", figures: { revenue: "150000000", ebitda: "10000000", interest: "6000000", principal_due: "6000000", total_debt: "120000000", current_assets: "90000000", current_liabilities: "60000000" } });
    const dscr = r.tests.find((t) => t.value === 0.83);
    expect(dscr?.result).toBe("breach");
    expect(r.tests.find((t) => t.value === 3)?.result).toBe("pass"); // 12 crore / (1 crore × 4)
    const [alert] = await getDb().select().from(monitoringAlerts).where(and(eq(monitoringAlerts.dealId, dealId), eq(monitoringAlerts.kind, "covenant_breach")));
    expect(alert!.raisedAt.getTime() - dscr!.testedAt.getTime()).toBeLessThan(60_000);
    const [w] = await getDb().select().from(watchlist).where(eq(watchlist.dealId, dealId));
    expect(w!.reason).toContain("DSCR");
    await expect(submitPeriodFigures(borrower, { dealId, period: "2026-Q2", figures: { ebitda: "1" } })).rejects.toMatchObject({ code: "ALREADY_SUBMITTED" });
    expect(await dbError(getDb().update(borrowerSubmissions).set({ note: "x" }).where(eq(borrowerSubmissions.id, r.submission.id)))).toMatch(/cannot be changed/);
    const mine = await lenderPortfolio(lender);
    expect(mine.submissions.map((s) => s.id)).toContain(r.submission.id);
    expect((await lenderPortfolio(otherLender)).submissions).toHaveLength(0);
    await expect(closeAlert(pa, { alertId: alert!.id, note: "short" })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await closeAlert(pa, { alertId: alert!.id, note: "Spoke to the promoter; one-off customer delay" });
  });

  it("the daily run chases overdue figures and flags a breach that had no alert in time", async () => {
    const now = new Date("2026-12-24T12:00:00Z");
    const out = await withTenant(SYSTEM_CONTEXT, (tx) => monitoringRunTx(tx, now));
    expect(out.period).toBe("2026-Q3");
    const [overdue] = await getDb().select().from(monitoringAlerts).where(and(eq(monitoringAlerts.dedupeKey, `overdue:${dealId}:2026-Q3`), eq(monitoringAlerts.status, "open")));
    expect(overdue).toBeTruthy();
    const [task] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "submission_2026-Q3")));
    expect(task!.orgId).toBe(borrowerOrg);
    // A breach recorded without an alert (as if alerting had failed) is caught.
    const [cov] = await getDb().select().from(covenants).where(and(eq(covenants.dealId, dealId), eq(covenants.metric, "dscr")));
    const [t] = await getDb().insert(covenantTests).values({ covenantId: cov!.id, dealId, period: "2025-Q4", value: 0.9, result: "breach", testedAt: new Date(Date.now() - 48 * 3_600_000) }).returning();
    await withTenant(SYSTEM_CONTEXT, (tx) => monitoringRunTx(tx, now));
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.dedupeKey, `breach_late:${t!.id}`));
    expect(ex).toMatchObject({ controlCode: "MON-01", status: "open" });
    // The borrower submits Q3: the overdue alert closes and the task is done.
    await submitPeriodFigures(borrower, { dealId, period: "2026-Q3", figures: { ebitda: "20000000", interest: "6000000", principal_due: "6000000", total_debt: "110000000" } });
    const [closed] = await getDb().select().from(monitoringAlerts).where(eq(monitoringAlerts.id, overdue!.id));
    expect(closed!.status).toBe("closed");
    const [doneTask] = await getDb().select().from(tasks).where(eq(tasks.id, task!.id));
    expect(doneTask!.status).toBe("done");
  });

  it("a lender report cannot be released by its preparer, and is final once released", async () => {
    const pa = await ctxFor("portfolio@arranger.example.test");
    const rep = await prepareLenderReport(pa, { dealId, period: "2026-Q3", commentary: "DSCR back above the covenant after a weak second quarter." });
    await expect(releaseLenderReport(pa, rep.id)).rejects.toMatchObject({ code: "SOD", rule: "SOD-6" });
    expect((await lenderPortfolio(lender)).reports).toHaveLength(0);
    await releaseLenderReport(await ctxFor("head@arranger.example.test"), rep.id);
    const seen = await lenderPortfolio(lender);
    expect(seen.reports[0]!.body).toContain("DSCR back above");
    await expect(prepareLenderReport(pa, { dealId, period: "2026-Q3", commentary: "Trying to change it after release" })).rejects.toMatchObject({ code: "RELEASED" });
    expect(await dbError(getDb().update(lenderReports).set({ body: "x" }).where(eq(lenderReports.id, rep.id)))).toMatch(/released report/);
    await setWatchlist(pa, { dealId, on: false, note: "Covenant met again in Q3; removed after review" });
    const v = await monitoringView(pa, dealId);
    expect(v.watchlist).toBeNull();
  });
});

describe("compliance", () => {
  it("a complaint escalates when overdue and raises an exception; only risk handles it", async () => {
    const g = await raiseGrievance(borrower, { category: "fees", description: "We were charged before the loan was fully disbursed, please check." });
    expect(g.ref).toMatch(/^GR-\d{6}-[0-9A-F]{4}$/);
    expect((await myGrievances(borrower)).map((x) => x.id)).toContain(g.id);
    await expect(updateGrievance(await ctxFor("rm@arranger.example.test"), { grievanceId: g.id, status: "in_progress" })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    const risk = await ctxFor("risk@arranger.example.test");
    await updateGrievance(risk, { grievanceId: g.id, status: "in_progress" });
    const later = new Date(Date.now() + 31 * 86_400_000);
    await withTenant(SYSTEM_CONTEXT, (tx) => escalateGrievancesTx(tx, later));
    const [after] = await getDb().select().from(grievances).where(eq(grievances.id, g.id));
    expect(after).toMatchObject({ status: "escalated", escalationLevel: 1 });
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.dedupeKey, `grievance:${g.id}:1`));
    expect(ex).toMatchObject({ controlCode: "GRV-01", ownerRole: "risk_compliance" });
    await expect(updateGrievance(risk, { grievanceId: g.id, status: "resolved", resolution: "short" })).rejects.toMatchObject({ code: "INVALID" });
    await updateGrievance(risk, { grievanceId: g.id, status: "resolved", resolution: "The fee is raised only on full disbursement; the earlier note was a draft and has been withdrawn." });
  });

  it("screens the borrower and its people; risk confirms or clears possible matches", async () => {
    expect(mockScreen("Ravi Minister")).toHaveLength(1);
    expect(mockScreen("Plain Name")).toHaveLength(0);
    await getDb().insert(persons).values({ orgId: borrowerOrg, fullName: "Sanctioned Test Person", isDirector: true });
    const r = await screenBorrower(await ctxFor("analyst@arranger.example.test"), borrowerOrg);
    expect(r.potentialMatches).toBe(1);
    const [hit] = await getDb().select().from(screenings).where(and(eq(screenings.orgId, borrowerOrg), eq(screenings.result, "potential_match")));
    expect(hit!.reviewStatus).toBe("pending");
    await expect(reviewScreening(await ctxFor("officer@arranger.example.test"), { screeningId: hit!.id, decision: "cleared", note: "Looks fine to me" })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    await reviewScreening(await ctxFor("risk@arranger.example.test"), { screeningId: hit!.id, decision: "confirmed", note: "Same name and date of birth on the list (synthetic)" });
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.dedupeKey, `screening:${hit!.id}`));
    expect(ex).toMatchObject({ controlCode: "AML-01", severity: "critical" });
    const c = await complianceView(await ctxFor("risk@arranger.example.test"));
    expect(c.screenings.some((s) => s.s.id === hit!.id)).toBe(true);
    const csv = await consentRegisterCsv(await ctxFor("risk@arranger.example.test"));
    expect(csv.split("\n")[0]).toBe("borrower,purpose,status,given_at,expires_at,withdrawn_at,text_sha256");
  });

  it("the management dashboard is for permitted roles only", async () => {
    const m = await misView(await ctxFor("head@arranger.example.test"));
    expect(m.pipeline.length).toBeGreaterThan(0);
    expect(m.portfolio.live).toBeGreaterThanOrEqual(1);
    await expect(misView(await ctxFor("rm@arranger.example.test"))).rejects.toMatchObject({ code: "NO_PERMISSION" });
  });
});
