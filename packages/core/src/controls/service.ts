import { aliasedTable, and, asc, desc, eq, gte, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { authUser, controlRuns, controls, exceptions, kriValues, type Tx } from "@msme/db";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { defineJob } from "../jobs/runner";
import { computeKris, KRI_DEFS, snapshotKris } from "./kri";
import { notifyRole, raiseException, recordControlRun } from "./exceptions";

export function ageBucket(raisedAt: Date, now = new Date()) {
  const days = Math.floor((now.getTime() - raisedAt.getTime()) / 86_400_000);
  if (days <= 7) return "0–7 days";
  if (days <= 30) return "8–30 days";
  if (days <= 90) return "31–90 days";
  return "Over 90 days";
}
export const AGE_BUCKETS = ["0–7 days", "8–30 days", "31–90 days", "Over 90 days"] as const;

export async function listControls(ctx: RequestContext) {
  return read(ctx, "control.view", async (tx) => {
    const rows = await tx.select().from(controls).orderBy(asc(controls.code));
    const runner = aliasedTable(authUser, "runner");
    const runs = await tx
      .select({ run: controlRuns, runBy: runner.name })
      .from(controlRuns)
      .leftJoin(runner, eq(runner.id, controlRuns.runBy))
      .orderBy(desc(controlRuns.ranAt))
      .limit(100);
    return rows.map((c) => ({ ...c, runs: runs.filter((r) => r.run.controlCode === c.code).slice(0, 5) }));
  });
}

const testSchema = z.object({
  controlCode: z.string(),
  result: z.enum(["pass", "fail"]),
  notes: z.string().trim().min(10, "Describe what you tested in at least 10 characters").max(2000),
  evidenceRef: z.string().trim().max(500).optional(),
});

/** A manual control test. A failed test raises an exception for someone else to clear. */
export async function recordControlTest(ctx: RequestContext, raw: z.input<typeof testSchema>) {
  const input = testSchema.parse(raw);
  return act(ctx, "control.manage", {}, async (tx) => {
    const [c] = await tx.select().from(controls).where(eq(controls.code, input.controlCode));
    if (!c) throw new DomainError("NOT_FOUND", "Control not found");
    if (c.status !== "active") throw new DomainError("NOT_ACTIVE", "This control is not live yet, so it cannot be tested");
    let exceptionId: string | null = null;
    if (input.result === "fail") {
      const { exception } = await raiseException(tx, actorOf(ctx), {
        code: "CONTROL_TEST_FAILED",
        severity: "high",
        title: `Control test failed: ${c.code} ${c.name}`,
        entityType: "control",
        entityId: c.code,
        controlCode: c.code,
        ownerRole: c.ownerRole,
        detail: { notes: input.notes, recordedBy: ctx.principal.userId },
        dedupeKey: `control:${c.code}`,
      });
      exceptionId = exception.id;
    }
    const run = await recordControlRun(tx, { controlCode: c.code, result: input.result, kind: "manual", notes: input.notes, evidenceRef: input.evidenceRef || null, runBy: ctx.principal.userId, exceptionId });
    await writeAudit(tx, actorOf(ctx), { action: "control.tested", entityType: "control", entityId: c.code, after: { result: input.result, runId: run.id, exceptionId } });
    return run;
  });
}

export async function listExceptions(ctx: RequestContext, filter: { status?: "open" | "cleared" | "all" } = {}) {
  return read(ctx, "control.view", async (tx) => {
    const assignee = aliasedTable(authUser, "assignee");
    const clearer = aliasedTable(authUser, "clearer");
    const status = filter.status ?? "open";
    const rows = await tx
      .select({ e: exceptions, assigneeName: assignee.name, clearedByName: clearer.name })
      .from(exceptions)
      .leftJoin(assignee, eq(assignee.id, exceptions.assignedTo))
      .leftJoin(clearer, eq(clearer.id, exceptions.clearedBy))
      .where(status === "all" ? sql`true` : eq(exceptions.status, status))
      .orderBy(status === "open" ? asc(exceptions.raisedAt) : desc(exceptions.raisedAt))
      .limit(300);
    const now = new Date();
    const list = rows.map((r) => ({ ...r, bucket: ageBucket(r.e.raisedAt, now), overdue: r.e.status === "open" && !!r.e.dueAt && r.e.dueAt < now }));
    const ageing = AGE_BUCKETS.map((b) => ({ bucket: b, count: list.filter((x) => x.e.status === "open" && x.bucket === b).length }));
    return { list, ageing };
  });
}

async function exceptionForUpdate(tx: Tx, id: string) {
  const [e] = await tx.select().from(exceptions).where(eq(exceptions.id, id)).for("update");
  if (!e) throw new DomainError("NOT_FOUND", "Exception not found");
  return e;
}

export async function takeException(ctx: RequestContext, id: string) {
  if (!hasPermissionInActiveOrg(ctx.principal, "control.manage") && !hasPermissionInActiveOrg(ctx.principal, "exception.clear")) {
    return act(ctx, "exception.clear", {}, async () => null); // refused and logged
  }
  return act(ctx, "control.view", {}, async (tx) => {
    const e = await exceptionForUpdate(tx, id);
    if (e.status !== "open") throw new DomainError("CLOSED", "This exception is already cleared");
    await tx.update(exceptions).set({ assignedTo: ctx.principal.userId }).where(eq(exceptions.id, id));
    await writeAudit(tx, actorOf(ctx), { action: "exception.assigned", entityType: "exception", entityId: id, after: { assignedTo: ctx.principal.userId } });
    return { ok: true };
  });
}

const clearSchema = z.object({ id: z.string().uuid(), note: z.string().trim().min(10, "Say how it was resolved in at least 10 characters").max(2000) });

/** Clearing needs exception.clear; whoever caused the exception cannot clear it (SOD-7). */
export async function clearException(ctx: RequestContext, raw: z.input<typeof clearSchema>) {
  const input = clearSchema.parse(raw);
  return act(
    ctx,
    "exception.clear",
    async (tx) => {
      const [e] = await tx.select({ raisedBy: exceptions.raisedBy }).from(exceptions).where(eq(exceptions.id, input.id));
      return { raisedBy: e?.raisedBy ?? null };
    },
    async (tx) => {
      const e = await exceptionForUpdate(tx, input.id);
      if (e.status !== "open") throw new DomainError("CLOSED", "This exception is already cleared");
      await tx.update(exceptions).set({ status: "cleared", clearedBy: ctx.principal.userId, clearedAt: new Date(), clearNote: input.note }).where(eq(exceptions.id, input.id));
      await writeAudit(tx, actorOf(ctx), { action: "exception.cleared", entityType: "exception", entityId: input.id, before: { status: "open" }, after: { status: "cleared", note: input.note } });
      return { ok: true };
    },
  );
}

export async function kriDashboard(ctx: RequestContext) {
  return read(ctx, "control.view", async (tx) => {
    const live = await computeKris(tx);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const history = await tx.select().from(kriValues).where(gte(kriValues.measuredAt, since)).orderBy(asc(kriValues.measuredAt));
    return { live, history: KRI_DEFS.map((d) => ({ key: d.key, points: history.filter((h) => h.kriKey === d.key).map((h) => ({ at: h.measuredAt, value: h.value, rag: h.rag })) })) };
  });
}

/** Exception ageing (SPEC 9): overdue exceptions escalate once a day until cleared. */
defineJob("controls.exception_ageing", "Escalate exceptions past their due date", async (tx) => {
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const overdue = await tx
    .select()
    .from(exceptions)
    .where(and(eq(exceptions.status, "open"), lt(exceptions.dueAt, now), or(isNull(exceptions.lastEscalatedAt), lt(exceptions.lastEscalatedAt, dayAgo))))
    .limit(500);
  for (const e of overdue) {
    await tx.update(exceptions).set({ escalationLevel: e.escalationLevel + 1, lastEscalatedAt: now }).where(eq(exceptions.id, e.id));
    await writeAudit(tx, { userId: null, orgId: null }, { action: "exception.escalated", entityType: "exception", entityId: e.id, after: { level: e.escalationLevel + 1 } });
    await notifyRole(tx, "risk_compliance", `Overdue exception: ${e.title ?? e.code}`, `The ${e.severity} exception "${e.title ?? e.code}" was due by ${e.dueAt?.toISOString()} and is still open (escalation ${e.escalationLevel + 1}).`);
  }
  await recordControlRun(tx, { controlCode: "EXC-01", result: "pass", kind: "automated", notes: `${overdue.length} overdue exceptions escalated` });
  return { escalated: overdue.length };
});

defineJob("controls.kri_snapshot", "Measure key risk indicators; raise an exception for any red reading", async (tx) => {
  const r = await snapshotKris(tx);
  await recordControlRun(tx, { controlCode: "KRI-01", result: "pass", kind: "automated", notes: `${r.measured} indicators measured, ${r.red} red` });
  return r;
});

/** Daily run used by the PoC's single cron: every scheduled control in one go. */
export const DAILY_JOBS = ["audit.verify_chain", "workflow.sla_check", "consents.expire", "documents.scan_pending", "documents.reminders", "controls.exception_ageing", "controls.kri_snapshot", "finance.reconcile", "monitoring.run", "grievances.escalate", "data.retention"] as const;

