import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import {
  authUser,
  borrowerSubmissions,
  consents,
  covenants,
  covenantTests,
  deals,
  disbursements,
  grievances,
  lenderReports,
  monitoringAlerts,
  organizations,
  referralPartners,
  persons,
  screenings,
  slaTimers,
  SYSTEM_CONTEXT,
  tasks,
  watchlist,
  withTenant,
  workflowInstances,
  type Tx,
} from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, logStaffAccess, read, requireStepUp, type RequestContext } from "../context";
import { csvCell } from "../csv";
import { istDate, istEndOfDay } from "../time";
import { notifyRole, raiseException, recordControlRun } from "../controls/exceptions";
import { notifyOrg } from "../crm/notify";
import { sha256 } from "../crm/documents";
import { defineJob } from "../jobs/runner";
import { acknowledgeComplaint, dataRequestsTx, legalHoldsTx } from "../compliance/service";
import { byChannelTx, byLenderTx, byRmTx, feeForecastTx, lostReasonsTx } from "../reports/service";

export type MonitoringRules = { alert_within_hours: number; submission_due_days: number; watchlist_review_days: number; grievance_resolution_days: number; grievance_escalation_days: number };
const SYSTEM = { userId: null, orgId: null };

async function rules(tx: Tx) {
  const v = await getEffectiveConfigTx(tx, "monitoring.rules");
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "monitoring.rules")!.initial) as MonitoringRules;
}
async function creditPolicy(tx: Tx) {
  const v = await getEffectiveConfigTx(tx, "credit.policy");
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "credit.policy")!.initial) as { min_dscr: number; max_debt_to_ebitda: number };
}
const addDays = (days: number) => istDate(new Date(), days);
const MONITORED = ["disbursed", "monitoring", "renewal_due"];

export const METRIC_LABELS: Record<string, string> = { dscr: "DSCR", debt_to_ebitda: "Debt to EBITDA (annualised)", current_ratio: "Current ratio", tol_tnw: "Outside liabilities to net worth", interest_cover: "Interest cover" };
export const SUBMISSION_FIELDS = ["revenue", "ebitda", "interest", "principal_due", "total_debt", "current_assets", "current_liabilities", "outside_liabilities", "net_worth"] as const;

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Quarterly covenant metrics from a submission (figures in rupees for the quarter), unrounded, so a
 * borderline value is tested as it is (1.245 fails a minimum of 1.25) and rounded only for display.
 * A leverage ratio over zero or negative EBITDA or net worth has no meaningful value and is as bad
 * as it can be: it is returned as Infinity, so a maximum covenant on it is breached, never passed.
 */
export function rawMetricsFrom(f: Record<string, string | number | undefined>) {
  const n = (k: string) => (f[k] === undefined || f[k] === "" ? null : Number(f[k]));
  const div = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : a / b);
  const leverage = (debt: number | null, base: number | null) => (debt === null || base === null ? null : base <= 0 ? (debt > 0 ? Infinity : null) : debt / base);
  const ebitda = n("ebitda");
  const service = n("interest") !== null && n("principal_due") !== null ? n("interest")! + n("principal_due")! : null;
  return {
    dscr: div(ebitda, service),
    debt_to_ebitda: leverage(n("total_debt"), ebitda === null ? null : ebitda * 4),
    current_ratio: div(n("current_assets"), n("current_liabilities")),
    tol_tnw: leverage(n("outside_liabilities"), n("net_worth")),
    interest_cover: div(ebitda, n("interest")),
  } as Record<string, number | null>;
}

/** The same metrics rounded to two places for screens (Infinity stays, shown as "no meaningful value"). */
export function metricsFrom(f: Record<string, string | number | undefined>) {
  return Object.fromEntries(Object.entries(rawMetricsFrom(f)).map(([k, v]) => [k, v === null || !Number.isFinite(v) ? v : round2(v)])) as Record<string, number | null>;
}

/** The last completed calendar quarter in India, like 2026-Q4, and the day its figures are due. */
export function lastQuarter(now = new Date(), dueDays = 45) {
  const [y, mo] = istDate(now).split("-").map(Number) as [number, number];
  const q = Math.floor((mo - 1) / 3); // current quarter index
  const year = q === 0 ? y - 1 : y;
  const lastQ = q === 0 ? 4 : q;
  const end = new Date(Date.UTC(year, lastQ * 3, 0));
  return { period: `${year}-Q${lastQ}`, dueOn: new Date(end.getTime() + dueDays * 86_400_000).toISOString().slice(0, 10) };
}

async function dealState(tx: Tx, dealId: string) {
  const [row] = await tx.select({ deal: deals, state: workflowInstances.state }).from(deals).innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id))).where(eq(deals.id, dealId));
  if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
  return row;
}

async function raiseAlert(tx: Tx, a: { dealId: string; kind: string; severity: "low" | "medium" | "high"; title: string; detail: Record<string, unknown>; dedupeKey: string }) {
  const [open] = await tx.select().from(monitoringAlerts).where(and(eq(monitoringAlerts.dedupeKey, a.dedupeKey), eq(monitoringAlerts.status, "open")));
  if (open) return { alert: open, created: false };
  const [row] = await tx.insert(monitoringAlerts).values(a).returning();
  const { deal } = await dealState(tx, a.dealId);
  await notifyRole(tx, "portfolio_analyst", `Alert on ${deal.code}: ${a.title}`, "Open the deal's monitoring page to review it.");
  const funded = await tx.selectDistinct({ org: disbursements.lenderOrgId }).from(disbursements).where(eq(disbursements.dealId, a.dealId));
  for (const f of funded) await notifyOrg(tx, f.org, `Monitoring alert on ${deal.code}`, `${a.title}. The arranger's portfolio team is following it up.`);
  return { alert: row!, created: true };
}

// ---------------------------------------------------------------- covenants and submissions

const covenantSchema = z.object({ dealId: z.string().uuid(), metric: z.enum(["dscr", "debt_to_ebitda", "current_ratio", "tol_tnw", "interest_cover"]), operator: z.enum(["min", "max"]), threshold: z.coerce.number().min(0).max(100) });

export async function addCovenant(ctx: RequestContext, raw: z.input<typeof covenantSchema>) {
  const input = covenantSchema.parse(raw);
  return act(ctx, "monitoring.manage", {}, async (tx) => {
    const [c] = await tx.insert(covenants).values({ ...input, createdBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "covenant.added", entityType: "deal", entityId: input.dealId, after: input });
    return c!;
  });
}

/** Standard covenants from credit policy: minimum DSCR and maximum debt to EBITDA. */
export async function addStandardCovenants(ctx: RequestContext, dealId: string) {
  return act(ctx, "monitoring.manage", {}, async (tx) => {
    const p = await creditPolicy(tx);
    const existing = await tx.select().from(covenants).where(and(eq(covenants.dealId, dealId), eq(covenants.status, "active")));
    const add = [
      { metric: "dscr", operator: "min", threshold: p.min_dscr },
      { metric: "debt_to_ebitda", operator: "max", threshold: p.max_debt_to_ebitda },
    ].filter((c) => !existing.some((e) => e.metric === c.metric));
    for (const c of add) await tx.insert(covenants).values({ dealId, ...c, createdBy: ctx.principal.userId });
    await writeAudit(tx, actorOf(ctx), { action: "covenant.standard_added", entityType: "deal", entityId: dealId, after: { added: add } });
    return { added: add.length };
  });
}

/** Tests every active covenant against a submission; a breach raises an alert at once and puts the deal on the watchlist. */
async function testSubmissionTx(tx: Tx, submission: typeof borrowerSubmissions.$inferSelect) {
  const r = await rules(tx);
  const m = rawMetricsFrom(submission.figures as Record<string, string>);
  const active = await tx.select().from(covenants).where(and(eq(covenants.dealId, submission.dealId), eq(covenants.status, "active")));
  const out = [];
  for (const c of active) {
    const [done] = await tx.select({ id: covenantTests.id }).from(covenantTests).where(and(eq(covenantTests.covenantId, c.id), eq(covenantTests.period, submission.period)));
    if (done) continue;
    const raw = m[c.metric] ?? null;
    const result = raw === null ? "no_data" : (c.operator === "min" ? raw < c.threshold : raw > c.threshold) ? "breach" : "pass";
    // Stored and shown rounded; a ratio over zero or negative earnings or net worth has no number to show.
    const value = raw === null || !Number.isFinite(raw) ? null : round2(raw);
    const shown = raw !== null && !Number.isFinite(raw) ? "has no meaningful value (zero or negative base)" : String(value);
    let alertId: string | null = null;
    if (result === "breach") {
      const { alert } = await raiseAlert(tx, { dealId: c.dealId, kind: "covenant_breach", severity: "high", title: `${METRIC_LABELS[c.metric]} ${shown} breaches the ${c.operator === "min" ? "minimum" : "maximum"} of ${c.threshold} for ${submission.period}`, detail: { covenantId: c.id, period: submission.period, value, threshold: c.threshold }, dedupeKey: `breach:${c.id}:${submission.period}` });
      alertId = alert.id;
      const [onList] = await tx.select({ id: watchlist.id }).from(watchlist).where(and(eq(watchlist.dealId, c.dealId), isNull(watchlist.removedAt)));
      if (!onList) await tx.insert(watchlist).values({ dealId: c.dealId, reason: `Covenant breach: ${METRIC_LABELS[c.metric]} for ${submission.period}`, reviewDue: addDays(r.watchlist_review_days) });
    }
    const [t] = await tx.insert(covenantTests).values({ covenantId: c.id, dealId: c.dealId, period: submission.period, value, result, submissionId: submission.id, alertId }).returning();
    out.push(t!);
  }
  return out;
}

const submissionSchema = z.object({ dealId: z.string().uuid(), period: z.string().regex(/^\d{4}-Q[1-4]$/, "Period like 2026-Q4"), figures: z.record(z.string(), z.union([z.string(), z.number()])), note: z.string().trim().max(1000).optional() });

/** The borrower submits its quarterly figures once; every lender that funded the deal sees the same submission. */
export async function submitPeriodFigures(ctx: RequestContext, raw: z.input<typeof submissionSchema>) {
  const input = submissionSchema.parse(raw);
  const figures: Record<string, string> = {};
  for (const k of SUBMISSION_FIELDS) {
    const v = String(input.figures[k] ?? "").replace(/[,\s₹]/g, "");
    if (v === "") continue;
    if (!/^-?\d+(\.\d{1,2})?$/.test(v)) throw new DomainError("INVALID", `${k}: "${input.figures[k]}" is not an amount`);
    figures[k] = v;
  }
  if (!figures.ebitda) throw new DomainError("INVALID", "Enter at least EBITDA for the quarter");
  const sub = await act(ctx, "submission.make", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [d] = await tx.select().from(deals).where(eq(deals.id, input.dealId));
    if (!d || d.borrowerOrgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Deal not found");
    const [dup] = await tx.select({ id: borrowerSubmissions.id }).from(borrowerSubmissions).where(and(eq(borrowerSubmissions.dealId, input.dealId), eq(borrowerSubmissions.period, input.period), eq(borrowerSubmissions.kind, "quarterly_financials")));
    if (dup) throw new DomainError("ALREADY_SUBMITTED", "Figures for this quarter are already in; ask the arranger if something needs correcting");
    const [s] = await tx.insert(borrowerSubmissions).values({ dealId: input.dealId, borrowerOrgId: ctx.principal.activeOrgId, period: input.period, figures, note: input.note ?? null, submittedBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "submission.made", entityType: "deal", entityId: input.dealId, after: { period: input.period, fields: Object.keys(figures) } });
    return s!;
  });
  // Test the covenants straight away, as the platform.
  const results = await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const t = await testSubmissionTx(tx, sub);
    const now = new Date();
    const done = await tx.update(tasks).set({ status: "done", completedAt: now, completedBy: ctx.principal.userId, completionNote: `Figures for ${sub.period} submitted`, updatedAt: now }).where(and(eq(tasks.dealId, sub.dealId), eq(tasks.templateKey, `submission_${sub.period}`), eq(tasks.status, "open"))).returning({ id: tasks.id });
    for (const x of done) await tx.update(slaTimers).set({ status: "met", updatedAt: now }).where(and(eq(slaTimers.taskId, x.id), eq(slaTimers.status, "running")));
    await tx.update(monitoringAlerts).set({ status: "closed", closedNote: "Figures submitted", closedAt: now }).where(and(eq(monitoringAlerts.dedupeKey, `overdue:${sub.dealId}:${sub.period}`), eq(monitoringAlerts.status, "open")));
    return t;
  });
  return { submission: sub, tests: results };
}

/**
 * Daily monitoring (MON-01): tests submissions not yet tested, chases overdue quarterly figures,
 * and checks every breach got its alert within the configured time.
 */
export async function monitoringRunTx(tx: Tx, now = new Date()) {
  const r = await rules(tx);
  let tested = 0;
  const subs = await tx.select().from(borrowerSubmissions);
  for (const s of subs) tested += (await testSubmissionTx(tx, s)).length;
  const { period, dueOn } = lastQuarter(now, r.submission_due_days);
  const today = istDate(now);
  let overdue = 0;
  const live = await tx.select({ deal: deals, state: workflowInstances.state }).from(deals).innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id))).where(inArray(workflowInstances.state, MONITORED));
  for (const { deal, state } of live) {
    const [cov] = await tx.select({ id: covenants.id }).from(covenants).where(and(eq(covenants.dealId, deal.id), eq(covenants.status, "active"))).limit(1);
    if (!cov) continue;
    const [sub] = await tx.select({ id: borrowerSubmissions.id }).from(borrowerSubmissions).where(and(eq(borrowerSubmissions.dealId, deal.id), eq(borrowerSubmissions.period, period)));
    if (sub) continue;
    // A task for the borrower as soon as the quarter ends; an alert once it is overdue.
    const key = `submission_${period}`;
    const [open] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.templateKey, key)));
    if (!open) {
      const dueAt = istEndOfDay(dueOn);
      const [t] = await tx.insert(tasks).values({ orgId: deal.borrowerOrgId, dealId: deal.id, dealRef: deal.code, workflowState: state, title: `Submit your figures for ${period}`, assigneeRole: "borrower_finance", required: false, dueAt, templateKey: key, href: "/borrower/monitoring" }).returning();
      await tx.insert(slaTimers).values({ taskId: t!.id, orgId: deal.borrowerOrgId, dueAt });
    }
    if (today > dueOn) {
      const { created } = await raiseAlert(tx, { dealId: deal.id, kind: "submission_overdue", severity: "medium", title: `Figures for ${period} are overdue (due ${dueOn})`, detail: { period, dueOn }, dedupeKey: `overdue:${deal.id}:${period}` });
      if (created) overdue++;
    }
  }
  // Every breach must have an alert raised within the configured time.
  const late = await tx
    .select({ t: covenantTests, alertAt: monitoringAlerts.raisedAt })
    .from(covenantTests)
    .leftJoin(monitoringAlerts, eq(monitoringAlerts.id, covenantTests.alertId))
    .where(eq(covenantTests.result, "breach"));
  const missed = late.filter((x) => !x.alertAt || x.alertAt.getTime() - x.t.testedAt.getTime() > r.alert_within_hours * 3_600_000);
  let exceptionId: string | null = null;
  for (const m of missed) {
    const { exception } = await raiseException(tx, SYSTEM, { code: "BREACH_ALERT_LATE", severity: "high", title: `A covenant breach for ${m.t.period} had no alert within ${r.alert_within_hours} hours`, entityType: "deal", entityId: m.t.dealId, controlCode: "MON-01", ownerRole: "portfolio_analyst", dedupeKey: `breach_late:${m.t.id}` });
    exceptionId = exception.id;
  }
  await recordControlRun(tx, { controlCode: "MON-01", result: missed.length ? "fail" : "pass", kind: "automated", notes: `${tested} test(s) run, ${overdue} overdue alert(s), ${missed.length} late breach alert(s)`, exceptionId });
  return { tested, overdue, lateAlerts: missed.length, period };
}

defineJob("monitoring.run", "Test borrower submissions against covenants, chase overdue figures, and check breach alerts were on time (MON-01)", (tx) => monitoringRunTx(tx));

export async function closeAlert(ctx: RequestContext, input: { alertId: string; note: string }) {
  if (input.note.trim().length < 10) throw new DomainError("REASON_REQUIRED", "Record what was done (at least 10 characters)");
  return act(ctx, "monitoring.manage", {}, async (tx) => {
    const [a] = await tx.select().from(monitoringAlerts).where(eq(monitoringAlerts.id, input.alertId)).for("update");
    if (!a || a.status !== "open") throw new DomainError("NOT_OPEN", "This alert is not open");
    await tx.update(monitoringAlerts).set({ status: "closed", closedBy: ctx.principal.userId, closedNote: input.note.trim(), closedAt: new Date() }).where(eq(monitoringAlerts.id, a.id));
    await writeAudit(tx, actorOf(ctx), { action: "alert.closed", entityType: "deal", entityId: a.dealId, after: { alertId: a.id, note: input.note.trim() } });
    return { ok: true };
  });
}

export async function setWatchlist(ctx: RequestContext, input: { dealId: string; on: boolean; note: string }) {
  if (input.note.trim().length < 10) throw new DomainError("REASON_REQUIRED", "Give the reason (at least 10 characters)");
  return act(ctx, "monitoring.manage", {}, async (tx) => {
    const r = await rules(tx);
    const [open] = await tx.select().from(watchlist).where(and(eq(watchlist.dealId, input.dealId), isNull(watchlist.removedAt)));
    if (input.on) {
      if (open) throw new DomainError("ALREADY", "The deal is already on the watchlist");
      await tx.insert(watchlist).values({ dealId: input.dealId, reason: input.note.trim(), addedBy: ctx.principal.userId, reviewDue: addDays(r.watchlist_review_days) });
    } else {
      if (!open) throw new DomainError("NOT_ON", "The deal is not on the watchlist");
      await tx.update(watchlist).set({ removedAt: new Date(), removedBy: ctx.principal.userId, removedNote: input.note.trim() }).where(eq(watchlist.id, open.id));
    }
    await writeAudit(tx, actorOf(ctx), { action: input.on ? "watchlist.added" : "watchlist.removed", entityType: "deal", entityId: input.dealId, after: { note: input.note.trim() } });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- lender reports

/** A lender report for one period, built from the submission and the covenant results. */
export async function prepareLenderReport(ctx: RequestContext, input: { dealId: string; period: string; commentary: string }) {
  if (input.commentary.trim().length < 10) throw new DomainError("INVALID", "Write the portfolio commentary (at least 10 characters)");
  return act(ctx, "report.prepare", {}, async (tx) => {
    const { deal } = await dealState(tx, input.dealId);
    const [sub] = await tx.select().from(borrowerSubmissions).where(and(eq(borrowerSubmissions.dealId, input.dealId), eq(borrowerSubmissions.period, input.period)));
    if (!sub) throw new DomainError("NO_SUBMISSION", "The borrower has not submitted figures for that period");
    const tests = await tx.select({ t: covenantTests, c: covenants }).from(covenantTests).innerJoin(covenants, eq(covenants.id, covenantTests.covenantId)).where(and(eq(covenantTests.dealId, input.dealId), eq(covenantTests.period, input.period)));
    const body = [
      `Lender report ${deal.code} ${deal.name}, ${input.period}`,
      "Borrower figures for the quarter (₹):",
      ...Object.entries(sub.figures as Record<string, string>).map(([k, v]) => `- ${k.replace(/_/g, " ")}: ${v}`),
      "Covenants:",
      ...(tests.length ? tests.map(({ t, c }) => `- ${METRIC_LABELS[c.metric]} ${c.operator === "min" ? "at least" : "at most"} ${c.threshold}: ${t.value ?? "no data"} (${t.result})`) : ["- none tested"]),
      `Commentary: ${input.commentary.trim()}`,
    ].join("\n");
    const [existing] = await tx.select().from(lenderReports).where(and(eq(lenderReports.dealId, input.dealId), eq(lenderReports.period, input.period)));
    if (existing?.status === "released") throw new DomainError("RELEASED", "The report for this period has been released and cannot change");
    const values = { body, sha256: sha256(body), preparedBy: ctx.principal.userId, preparedAt: new Date() };
    const [rep] = existing ? await tx.update(lenderReports).set(values).where(eq(lenderReports.id, existing.id)).returning() : await tx.insert(lenderReports).values({ dealId: input.dealId, period: input.period, ...values }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "lender_report.prepared", entityType: "deal", entityId: input.dealId, after: { period: input.period, sha256: values.sha256 } });
    return rep!;
  });
}

/** Releases a report to the lenders; its preparer cannot release it (SOD-6). */
export async function releaseLenderReport(ctx: RequestContext, reportId: string) {
  const facts = await read(ctx, "deal.view", async (tx) => (await tx.select({ preparedBy: lenderReports.preparedBy }).from(lenderReports).where(eq(lenderReports.id, reportId)))[0]);
  if (!facts) throw new DomainError("NOT_FOUND", "Report not found");
  return act(ctx, "report.release", { preparedBy: facts.preparedBy }, async (tx) => {
    const [rep] = await tx.select().from(lenderReports).where(eq(lenderReports.id, reportId)).for("update");
    if (rep!.status !== "draft") throw new DomainError("RELEASED", "Already released");
    if (sha256(rep!.body) !== rep!.sha256) throw new DomainError("TAMPERED", "The report text does not match its fingerprint");
    await tx.update(lenderReports).set({ status: "released", releasedBy: ctx.principal.userId, releasedAt: new Date() }).where(eq(lenderReports.id, rep!.id));
    const funded = await tx.selectDistinct({ org: disbursements.lenderOrgId }).from(disbursements).where(eq(disbursements.dealId, rep!.dealId));
    const { deal } = await dealState(tx, rep!.dealId);
    for (const f of funded) await notifyOrg(tx, f.org, `Lender report ${deal.code} ${rep!.period}`, "The quarterly report is in your portfolio view.");
    await writeAudit(tx, actorOf(ctx), { action: "lender_report.released", entityType: "deal", entityId: rep!.dealId, after: { period: rep!.period, lenders: funded.length } });
    return { ok: true };
  });
}

export async function monitoringView(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    await logStaffAccess(tx, ctx, { dealId }, "deal.monitoring");
    const { deal, state } = await dealState(tx, dealId);
    const cov = await tx.select().from(covenants).where(eq(covenants.dealId, dealId)).orderBy(asc(covenants.createdAt));
    const subs = await tx.select().from(borrowerSubmissions).where(eq(borrowerSubmissions.dealId, dealId)).orderBy(desc(borrowerSubmissions.period));
    const tests = await tx.select().from(covenantTests).where(eq(covenantTests.dealId, dealId)).orderBy(desc(covenantTests.period));
    const alerts = await tx.select().from(monitoringAlerts).where(eq(monitoringAlerts.dealId, dealId)).orderBy(desc(monitoringAlerts.raisedAt));
    const [onWatch] = await tx.select().from(watchlist).where(and(eq(watchlist.dealId, dealId), isNull(watchlist.removedAt)));
    const reports = await tx.select({ r: lenderReports, preparer: authUser.name }).from(lenderReports).leftJoin(authUser, eq(authUser.id, lenderReports.preparedBy)).where(eq(lenderReports.dealId, dealId)).orderBy(desc(lenderReports.period));
    return { deal, state, covenants: cov, submissions: subs, tests, alerts, watchlist: onWatch ?? null, reports };
  });
}

/** The borrower's monitored deals, covenants, results and what is due. */
export async function borrowerMonitoring(ctx: RequestContext) {
  return read(ctx, "task.view", async (tx) => {
    const mine = await tx.select({ deal: deals, state: workflowInstances.state }).from(deals).innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id))).where(and(eq(deals.borrowerOrgId, ctx.principal.activeOrgId), inArray(workflowInstances.state, MONITORED)));
    const ids = mine.map((m) => m.deal.id);
    const cov = ids.length ? await tx.select().from(covenants).where(inArray(covenants.dealId, ids)) : [];
    const subs = ids.length ? await tx.select().from(borrowerSubmissions).where(inArray(borrowerSubmissions.dealId, ids)).orderBy(desc(borrowerSubmissions.period)) : [];
    const tests = ids.length ? await tx.select().from(covenantTests).where(inArray(covenantTests.dealId, ids)) : [];
    const r = await withTenant(SYSTEM_CONTEXT, (t) => rules(t));
    return { deals: mine, covenants: cov, submissions: subs, tests, due: lastQuarter(new Date(), r.submission_due_days) };
  });
}

/** A lender's funded deals: the shared submissions and released reports. */
export async function lenderPortfolio(ctx: RequestContext) {
  return read(ctx, "deal_room.view", async (tx) => {
    const funded = await tx.select().from(disbursements).where(eq(disbursements.lenderOrgId, ctx.principal.activeOrgId));
    const ids = funded.map((f) => f.dealId);
    if (!ids.length) return { funded: [], submissions: [], reports: [], tests: [], covenants: [] };
    const subs = await tx.select().from(borrowerSubmissions).where(inArray(borrowerSubmissions.dealId, ids)).orderBy(desc(borrowerSubmissions.period));
    const reps = await tx.select().from(lenderReports).where(inArray(lenderReports.dealId, ids)).orderBy(desc(lenderReports.period));
    const tests = await tx.select().from(covenantTests).where(inArray(covenantTests.dealId, ids));
    const cov = await tx.select().from(covenants).where(inArray(covenants.dealId, ids));
    const names = await withTenant(SYSTEM_CONTEXT, (t) => t.select({ id: deals.id, code: deals.code, name: deals.name }).from(deals).where(inArray(deals.id, ids)));
    return { funded: funded.map((f) => ({ ...f, deal: names.find((n) => n.id === f.dealId) ?? null })), submissions: subs, reports: reps, tests, covenants: cov };
  });
}

// ---------------------------------------------------------------- grievances

const grievanceSchema = z.object({ category: z.enum(["service", "fees", "data_privacy", "conduct", "other"]), description: z.string().trim().min(20, "Describe the complaint in at least 20 characters").max(4000), dealId: z.string().uuid().optional() });

export async function raiseGrievance(ctx: RequestContext, raw: z.input<typeof grievanceSchema>) {
  const input = grievanceSchema.parse(raw);
  const r = await withTenant(SYSTEM_CONTEXT, (tx) => rules(tx));
  return act(ctx, "grievance.raise", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const ref = `GR-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
    const [g] = await tx.insert(grievances).values({ ref, orgId: ctx.principal.activeOrgId, raisedBy: ctx.principal.userId, dealId: input.dealId ?? null, category: input.category, description: input.description, dueAt: new Date(Date.now() + r.grievance_resolution_days * 86_400_000) }).returning();
    await notifyRole(tx, "risk_compliance", `New complaint ${ref}`, `A ${input.category.replace("_", " ")} complaint was raised. It is due for resolution within ${r.grievance_resolution_days} days.`);
    await acknowledgeComplaint(tx, ctx.principal.userId, ref, g!.dueAt);
    await writeAudit(tx, actorOf(ctx), { action: "grievance.raised", entityType: "grievance", entityId: g!.id, after: { ref, category: input.category } });
    return g!;
  });
}

export async function updateGrievance(ctx: RequestContext, input: { grievanceId: string; status: "in_progress" | "resolved"; resolution?: string }) {
  if (input.status === "resolved" && (input.resolution ?? "").trim().length < 20) throw new DomainError("INVALID", "Write the resolution sent to the complainant (at least 20 characters)");
  return act(ctx, "grievance.manage", {}, async (tx) => {
    const [g] = await tx.select().from(grievances).where(eq(grievances.id, input.grievanceId)).for("update");
    if (!g || g.status === "resolved") throw new DomainError("CLOSED", "This complaint is closed");
    await tx.update(grievances).set({ status: input.status, ...(input.status === "resolved" ? { resolution: input.resolution!.trim(), resolvedBy: ctx.principal.userId, resolvedAt: new Date() } : {}) }).where(eq(grievances.id, g.id));
    if (input.status === "resolved") await notifyOrg(tx, g.orgId, `Your complaint ${g.ref} is resolved`, input.resolution!.trim());
    await writeAudit(tx, actorOf(ctx), { action: `grievance.${input.status}`, entityType: "grievance", entityId: g.id, after: { ref: g.ref } });
    return { ok: true };
  });
}

/** Escalates complaints past their time limit (GRV-01); each escalation adds another period and raises an exception. */
export async function escalateGrievancesTx(tx: Tx, now = new Date()) {
  const r = await rules(tx);
  const overdue = await tx.select().from(grievances).where(and(ne(grievances.status, "resolved"), lt(grievances.dueAt, now)));
  let exceptionId: string | null = null;
  for (const g of overdue) {
    const level = g.escalationLevel + 1;
    await tx.update(grievances).set({ status: "escalated", escalationLevel: level, escalatedAt: now, dueAt: new Date(now.getTime() + r.grievance_escalation_days * 86_400_000) }).where(eq(grievances.id, g.id));
    const { exception } = await raiseException(tx, SYSTEM, { code: "GRIEVANCE_OVERDUE", severity: level > 1 ? "critical" : "high", title: `Complaint ${g.ref} is past its time limit (escalation ${level})`, entityType: "grievance", entityId: g.id, controlCode: "GRV-01", ownerRole: "risk_compliance", dedupeKey: `grievance:${g.id}:${level}` });
    exceptionId = exception.id;
    await notifyRole(tx, "risk_compliance", `Complaint ${g.ref} escalated`, `It passed its time limit and is now at escalation level ${level}.`);
    await writeAudit(tx, SYSTEM, { action: "grievance.escalated", entityType: "grievance", entityId: g.id, after: { ref: g.ref, level } });
  }
  await recordControlRun(tx, { controlCode: "GRV-01", result: overdue.length ? "fail" : "pass", kind: "automated", notes: `${overdue.length} complaint(s) escalated`, exceptionId });
  return { escalated: overdue.length };
}

defineJob("grievances.escalate", "Escalate complaints past their time limit (GRV-01)", (tx) => escalateGrievancesTx(tx));

// ---------------------------------------------------------------- screening

/** Test screening lists: names containing "Sanctioned" match a sanctions list; "Minister" or "PEP" a PEP list. */
export function mockScreen(name: string) {
  const matches: { list: string; matchedName: string; score: number }[] = [];
  if (/sanctioned/i.test(name)) matches.push({ list: "Sanctions (test list)", matchedName: name.toUpperCase(), score: 92 });
  if (/\bminister\b|\bpep\b/i.test(name)) matches.push({ list: "Politically exposed persons (test list)", matchedName: name.toUpperCase(), score: 85 });
  return matches;
}

export async function screenBorrower(ctx: RequestContext, borrowerOrgId: string) {
  return act(ctx, "screening.run", {}, async (tx) => {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, borrowerOrgId));
    if (!org || org.type !== "borrower") throw new DomainError("NOT_FOUND", "Borrower not found");
    const people = await tx.select({ id: persons.id, name: persons.fullName }).from(persons).where(eq(persons.orgId, borrowerOrgId));
    const subjects = [{ type: "organization", id: org.id, name: org.name }, ...people.map((p) => ({ type: "person", id: p.id, name: p.name }))];
    const out = [];
    for (const s of subjects) {
      const matches = mockScreen(s.name);
      const [row] = await tx.insert(screenings).values({ orgId: borrowerOrgId, subjectType: s.type, subjectId: s.id, name: s.name, lists: ["Sanctions (test list)", "Politically exposed persons (test list)"], result: matches.length ? "potential_match" : "clear", matches, reviewStatus: matches.length ? "pending" : "not_needed", screenedBy: ctx.principal.userId }).returning();
      out.push(row!);
    }
    const hits = out.filter((o) => o.result === "potential_match");
    if (hits.length) await notifyRole(tx, "risk_compliance", `Possible screening match: ${org.name}`, `${hits.length} possible match(es) need review in Compliance.`);
    await writeAudit(tx, actorOf(ctx), { action: "screening.run", entityType: "organization", entityId: borrowerOrgId, after: { subjects: out.length, potentialMatches: hits.length } });
    return { screened: out.length, potentialMatches: hits.length };
  });
}

export async function reviewScreening(ctx: RequestContext, input: { screeningId: string; decision: "cleared" | "confirmed"; note: string }) {
  if (input.note.trim().length < 10) throw new DomainError("REASON_REQUIRED", "Record the basis for the decision (at least 10 characters)");
  return act(ctx, "screening.review", {}, async (tx) => {
    const [s] = await tx.select().from(screenings).where(eq(screenings.id, input.screeningId)).for("update");
    if (!s || s.reviewStatus !== "pending") throw new DomainError("NOT_PENDING", "Nothing to review");
    await tx.update(screenings).set({ reviewStatus: input.decision, reviewedBy: ctx.principal.userId, reviewNote: input.note.trim(), reviewedAt: new Date() }).where(eq(screenings.id, s.id));
    if (input.decision === "confirmed") await raiseException(tx, actorOf(ctx), { code: "SCREENING_MATCH", severity: "critical", title: `Confirmed screening match: ${s.name}`, entityType: "organization", entityId: s.orgId, controlCode: "AML-01", ownerRole: "risk_compliance", dedupeKey: `screening:${s.id}` });
    await writeAudit(tx, actorOf(ctx), { action: `screening.${input.decision}`, entityType: "organization", entityId: s.orgId, after: { name: s.name, note: input.note.trim() } });
    return { ok: true };
  });
}

export async function complianceView(ctx: RequestContext) {
  return read(ctx, "control.view", async (tx) => {
    const g = await tx.select({ g: grievances, org: organizations.name }).from(grievances).innerJoin(organizations, eq(organizations.id, grievances.orgId)).orderBy(desc(grievances.createdAt));
    const sc = await tx.select({ s: screenings, org: organizations.name }).from(screenings).innerJoin(organizations, eq(organizations.id, screenings.orgId)).orderBy(desc(screenings.screenedAt)).limit(200);
    const borrowers = await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.type, "borrower")).orderBy(organizations.name);
    const partners = await tx.select({ id: referralPartners.id, code: referralPartners.code, name: organizations.name, kycStatus: referralPartners.kycStatus, kycCheckedAt: referralPartners.kycCheckedAt, kycNote: referralPartners.kycNote }).from(referralPartners).innerJoin(organizations, eq(organizations.id, referralPartners.orgId)).orderBy(organizations.name);
    const dataRequestRows = await dataRequestsTx(tx);
    const holds = await legalHoldsTx(tx);
    const dealList = await tx.select({ id: deals.id, code: deals.code, name: deals.name }).from(deals).orderBy(desc(deals.createdAt)).limit(200);
    return { grievances: g, screenings: sc, borrowers, partners, dataRequests: dataRequestRows, holds, deals: dealList };
  });
}

/** The complainant's own complaints. */
export async function myGrievances(ctx: RequestContext) {
  return read(ctx, "grievance.raise", (tx) => tx.select().from(grievances).where(eq(grievances.orgId, ctx.principal.activeOrgId)).orderBy(desc(grievances.createdAt)));
}

/** Consent register as CSV (the consent register report). */
export async function consentRegisterCsv(ctx: RequestContext) {
  await requireStepUp(ctx, "consent.view");
  return act(ctx, "consent.view", {}, async (tx) => {
    const rows = await tx.select({ c: consents, org: organizations.name }).from(consents).innerJoin(organizations, eq(organizations.id, consents.orgId)).orderBy(desc(consents.givenAt)).limit(50_000);
    // Borrowers choose their own organisation names at sign-up, so neutralise formulas.
    const cell = csvCell;
    const lines = ["borrower,purpose,status,given_at,expires_at,withdrawn_at,text_sha256"];
    for (const { c, org } of rows) lines.push([cell(org), cell(c.purpose), cell(c.status), cell(c.givenAt?.toISOString()), cell(c.expiresAt?.toISOString()), cell(c.withdrawnAt?.toISOString()), cell(c.textSha256)].join(","));
    await writeAudit(tx, actorOf(ctx), { action: "consent.register_exported", entityType: "consent", entityId: null, after: { rows: rows.length } });
    return lines.join("\n") + "\n";
  });
}

// ---------------------------------------------------------------- MIS

/** Management dashboard: pipeline, conversion, fees, time in stage, portfolio quality. */
export async function misView(ctx: RequestContext) {
  return read(ctx, "mis.view", async (tx) => {
    const pipeline = (await tx.execute(sql`select w.state, count(*)::int as deals, coalesce(sum(d.amount_paise), 0)::text as amount_paise from deals d join workflow_instances w on w.entity_type = 'deal' and w.entity_id = d.id group by w.state`)).rows as { state: string; deals: number; amount_paise: string }[];
    const reached = (await tx.execute(sql`select to_state, count(distinct instance_id)::int as n from workflow_transitions where to_state in ('qualified','mandated','approved','disbursed','declined') group by to_state`)).rows as { to_state: string; n: number }[];
    const [leadCount] = (await tx.execute(sql`select count(*)::int as total, count(*) filter (where status = 'converted')::int as converted from leads`)).rows as { total: number; converted: number }[];
    const [dealCount] = (await tx.execute(sql`select count(*)::int as n from deals`)).rows as { n: number }[];
    const [fees] = (await tx.execute(sql`select coalesce(sum(i.total_paise), 0)::text as invoiced, coalesce((select sum(r.amount_paise) from receipts r join invoices i2 on i2.id = r.invoice_id where i2.status <> 'cancelled'), 0)::text as received, coalesce(sum(i.total_paise) filter (where i.status = 'issued' and i.due_on < to_char(now(), 'YYYY-MM-DD')), 0)::text as overdue from invoices i where i.status <> 'cancelled'`)).rows as { invoiced: string; received: string; overdue: string }[];
    const timeInStage = (await tx.execute(sql`with t as (select instance_id, to_state, occurred_at, lead(occurred_at) over (partition by instance_id order by occurred_at) as next_at from workflow_transitions) select to_state as stage, round(avg(extract(epoch from next_at - occurred_at)) / 86400.0, 1)::float as days, count(*)::int as moves from t where next_at is not null group by to_state`)).rows as { stage: string; days: number; moves: number }[];
    const [portfolio] = (await tx.execute(sql`select count(distinct d.id)::int as live, coalesce(sum(d.amount_paise), 0)::text as amount_paise, (select count(*)::int from watchlist where removed_at is null) as watchlist, (select count(*)::int from monitoring_alerts where status = 'open' and kind = 'covenant_breach') as breaches, (select count(*)::int from monitoring_alerts where status = 'open' and kind = 'submission_overdue') as overdue from deals d join workflow_instances w on w.entity_type = 'deal' and w.entity_id = d.id where w.state in ('disbursed','monitoring','renewal_due')`)).rows as { live: number; amount_paise: string; watchlist: number; breaches: number; overdue: number }[];
    const [forecast, byChannel, byLender, byRm, lostReasons] = [await feeForecastTx(tx), await byChannelTx(tx), await byLenderTx(tx), await byRmTx(tx), await lostReasonsTx(tx)];
    return { lostReasons, pipeline, reached: Object.fromEntries(reached.map((r) => [r.to_state, r.n])), leads: leadCount!, deals: dealCount!.n, fees: fees!, timeInStage, portfolio: portfolio!, forecast, byChannel, byLender, byRm };
  });
}

