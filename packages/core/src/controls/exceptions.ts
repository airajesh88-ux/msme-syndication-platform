import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { writeAudit, type AuditActor } from "@msme/audit";
import { authUser, controlRuns, controls, devOutbox, exceptions, memberships, organizations, type Tx } from "@msme/db";

export type Severity = "low" | "medium" | "high" | "critical";

/** Days to clear an exception, by severity (PoC default; see OPEN_QUESTIONS). */
export const EXCEPTION_DUE_DAYS: Record<Severity, number> = { critical: 1, high: 3, medium: 7, low: 14 };

export interface RaiseInput {
  code: string;
  severity: Severity;
  title: string;
  entityType?: string | null;
  entityId?: string | null;
  detail?: Record<string, unknown>;
  controlCode?: string | null;
  ownerRole?: string;
  raisedBy?: string | null;
  /** One open exception per key: the same failure again leaves the existing one open. */
  dedupeKey?: string | null;
}

/** controls.raiseException (SPEC 9). Returns the open exception, new or existing. */
export async function raiseException(tx: Tx, actor: AuditActor, input: RaiseInput) {
  const dueAt = new Date(Date.now() + EXCEPTION_DUE_DAYS[input.severity] * 86_400_000);
  const [row] = await tx
    .insert(exceptions)
    .values({
      code: input.code,
      severity: input.severity,
      title: input.title,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      detail: input.detail ?? null,
      controlCode: input.controlCode ?? null,
      ownerRole: input.ownerRole ?? "risk_compliance",
      raisedBy: input.raisedBy ?? actor.userId ?? null,
      dueAt,
      dedupeKey: input.dedupeKey ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [existing] = await tx.select().from(exceptions).where(and(eq(exceptions.dedupeKey, input.dedupeKey!), eq(exceptions.status, "open")));
    return { exception: existing!, created: false };
  }
  await writeAudit(tx, actor, { action: "exception.raised", entityType: "exception", entityId: row.id, after: { code: row.code, severity: row.severity, title: row.title, entityType: row.entityType, entityId: row.entityId } });
  await notifyRole(tx, row.ownerRole ?? "risk_compliance", `Exception raised: ${row.title}`, `A ${row.severity} exception (${row.code}) was raised and is due by ${dueAt.toISOString()}. Open the controls hub to review it.`);
  return { exception: row, created: true };
}

/** Records an automated or manual control run and updates the register. */
export async function recordControlRun(
  tx: Tx,
  run: { controlCode: string; result: "pass" | "fail"; kind: "automated" | "manual"; notes?: string | null; evidenceRef?: string | null; runBy?: string | null; jobRunId?: string | null; exceptionId?: string | null },
) {
  const [row] = await tx
    .insert(controlRuns)
    .values({ ...run, notes: run.notes ?? null, evidenceRef: run.evidenceRef ?? null, runBy: run.runBy ?? null, jobRunId: run.jobRunId ?? null, exceptionId: run.exceptionId ?? null })
    .returning();
  await tx.update(controls).set({ lastRunAt: row!.ranAt, lastResult: run.result }).where(eq(controls.code, run.controlCode));
  return row!;
}

/** Emails (to the synthetic outbox in the PoC) everyone who holds a platform role. */
export async function notifyRole(tx: Tx, roleKey: string, subject: string, body: string) {
  // Staff accounts are hidden by row-level security from borrower, lender, partner and agency
  // sessions, so the recipients come from a database function that returns platform staff only.
  const users = (await tx.execute(sql`select id, email, name from app_staff_with_role(${roleKey})`)).rows as { id: string; email: string; name: string }[];
  if (users.length) await tx.insert(devOutbox).values(users.map((u) => ({ channel: "email", recipient: u.email.toLowerCase(), subject, body })));
  return users.length;
}

export async function usersWithRole(tx: Tx, roleKey: string, orgId?: string) {
  return tx
    .select({ id: authUser.id, email: authUser.email, name: authUser.name })
    .from(memberships)
    .innerJoin(authUser, eq(authUser.id, memberships.userId))
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(
      and(
        eq(memberships.roleKey, roleKey),
        eq(memberships.status, "active"),
        or(isNull(memberships.expiresAt), gt(memberships.expiresAt, sql`now()`)),
        eq(organizations.status, "active"),
        orgId ? eq(memberships.orgId, orgId) : sql`true`,
        eq(authUser.status, "active"),
      ),
    );
}

export const openExceptionStatuses = ["open"] as const;
export const inOpen = () => inArray(exceptions.status, [...openExceptionStatuses]);
