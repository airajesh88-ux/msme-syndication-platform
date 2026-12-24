import { and, eq, gte, lt, sql } from "drizzle-orm";
import { exceptions, jobRuns, kriValues, reconBreaks, slaTimers, tasks, workflowTransitions, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { raiseException } from "./exceptions";

export const KRI_DEFS = [
  { key: "open_exceptions", label: "Open exceptions", note: "Exceptions not yet cleared" },
  { key: "exceptions_over_30_days", label: "Exceptions open over 30 days", note: "Ageing of open exceptions" },
  { key: "overdue_tasks", label: "Overdue tasks", note: "Open tasks past their deadline" },
  { key: "sla_breaches_30_days", label: "Missed deadlines (30 days)", note: "Tasks escalated after missing a deadline" },
  { key: "repeat_sla_breaches_30_days", label: "Missed twice (30 days)", note: "Tasks that missed the escalated deadline too" },
  { key: "guard_overrides_30_days", label: "Stage-rule overrides (30 days)", note: "Deals moved on without their stage tasks done" },
  { key: "failed_jobs_7_days", label: "Failed jobs (7 days)", note: "Scheduled jobs that ended in an error" },
  { key: "reconciliation_breaks", label: "Reconciliation breaks", note: "Open breaks from the reconciliations, not yet resolved" },
  { key: "on_time_pct_by_stage", label: "On time, weakest stage (30 days)", note: "Share of deadlines met at the stage with the lowest share; lower is worse", lowerIsWorse: true },
] as const;
export type KriKey = (typeof KRI_DEFS)[number]["key"];
type Thresholds = Record<string, { amber: number; red: number }>;

export function ragFor(value: number, t?: { amber: number; red: number }, lowerIsWorse = false): "green" | "amber" | "red" {
  if (!t) return "green";
  if (lowerIsWorse) return value <= t.red ? "red" : value <= t.amber ? "amber" : "green";
  if (value >= t.red) return "red";
  if (value >= t.amber) return "amber";
  return "green";
}

const count = sql<number>`count(*)::int`;

/** KRI calculations (SPEC 9): open exceptions by age, SLA breaches, overrides, failed jobs, recon breaks. */
export async function computeKris(tx: Tx, now = new Date()) {
  const d30 = new Date(now.getTime() - 30 * 86_400_000);
  const d7 = new Date(now.getTime() - 7 * 86_400_000);
  const one = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  const values: Record<KriKey, number> = {
    open_exceptions: await one(tx.select({ n: count }).from(exceptions).where(eq(exceptions.status, "open"))),
    exceptions_over_30_days: await one(tx.select({ n: count }).from(exceptions).where(and(eq(exceptions.status, "open"), lt(exceptions.raisedAt, d30)))),
    overdue_tasks: await one(tx.select({ n: count }).from(tasks).where(and(eq(tasks.status, "open"), lt(tasks.dueAt, now)))),
    sla_breaches_30_days: await one(tx.select({ n: count }).from(slaTimers).where(gte(slaTimers.firstBreachedAt, d30))),
    repeat_sla_breaches_30_days: await one(tx.select({ n: count }).from(slaTimers).where(and(eq(slaTimers.breachCount, 2), gte(slaTimers.firstBreachedAt, d30)))),
    guard_overrides_30_days: await one(tx.select({ n: count }).from(workflowTransitions).where(and(sql`${workflowTransitions.overrideReason} is not null`, gte(workflowTransitions.occurredAt, d30)))),
    failed_jobs_7_days: await one(tx.select({ n: count }).from(jobRuns).where(and(eq(jobRuns.status, "failed"), gte(jobRuns.startedAt, d7)))),
    reconciliation_breaks: await one(tx.select({ n: count }).from(reconBreaks).where(eq(reconBreaks.status, "open"))),
    on_time_pct_by_stage: 100,
  };
  const byStage = await onTimeByStage(tx, d30);
  if (byStage.length) values.on_time_pct_by_stage = Math.min(...byStage.map((s) => s.onTimePct));
  const cfg = await getEffectiveConfigTx(tx, "controls.kri_thresholds", now);
  // Indicators added after a deployment fall back to their default levels until someone approves new ones.
  const thresholds = { ...(CONFIG_ITEMS.find((c) => c.key === "controls.kri_thresholds")!.initial as Thresholds), ...((cfg?.value ?? {}) as Thresholds) };
  return KRI_DEFS.map((d) => {
    const lower = "lowerIsWorse" in d && d.lowerIsWorse;
    return { ...d, value: values[d.key], thresholds: thresholds[d.key] ?? null, rag: ragFor(values[d.key], thresholds[d.key], lower), ...(d.key === "on_time_pct_by_stage" ? { breakdown: byStage } : {}) };
  });
}

/** Deadlines met against deadlines that came due, by deal stage, for tasks whose deadline fell since `since` (COO-3). */
export async function onTimeByStage(tx: Tx, since: Date) {
  const rows = (
    await tx.execute(sql`select coalesce(t.workflow_state, 'no_stage') as stage,
        count(*) filter (where s.status = 'met' and s.breach_count = 0)::int as on_time,
        count(*) filter (where s.breach_count > 0 or s.status = 'breached')::int as late
      from sla_timers s join tasks t on t.id = s.task_id
      where s.due_at >= ${since} and (s.status in ('met','breached') or s.breach_count > 0)
      group by 1 order by 1`)
  ).rows as { stage: string; on_time: number; late: number }[];
  return rows.filter((r) => r.on_time + r.late > 0).map((r) => ({ stage: r.stage, onTime: r.on_time, late: r.late, onTimePct: Math.floor((r.on_time * 100) / (r.on_time + r.late)) }));
}

/** Stores a reading of every KRI; a red reading raises one open exception per indicator. */
export async function snapshotKris(tx: Tx) {
  const kris = await computeKris(tx);
  await tx.insert(kriValues).values(kris.map((k) => ({ kriKey: k.key, value: k.value, rag: k.rag, detail: { thresholds: k.thresholds } })));
  let red = 0;
  for (const k of kris.filter((x) => x.rag === "red")) {
    red++;
    await raiseException(tx, { userId: null, orgId: null }, {
      code: "KRI_RED",
      severity: "medium",
      title: `Risk indicator is red: ${k.label} at ${k.value}`,
      entityType: "kri",
      entityId: k.key,
      controlCode: "KRI-01",
      detail: { value: k.value, thresholds: k.thresholds },
      dedupeKey: `kri:${k.key}`,
    });
  }
  return { measured: kris.length, red };
}
