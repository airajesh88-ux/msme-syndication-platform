import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { writeAudit } from "@msme/audit";
import { authUser, devOutbox, memberships, slaTimers, tasks, type Tx } from "@msme/db";
import { notifyRole, raiseException, recordControlRun } from "../controls/exceptions";
import { defineJob } from "../jobs/runner";
import { workflowConfig } from "./config";

const SYSTEM = { userId: null, orgId: null };

/**
 * Closes the running deadline timers of finished tasks. A task finished after its deadline counts as
 * late even when the hourly check had not yet run (otherwise late work showed as on time in the KRIs).
 */
export async function closeTimersTx(tx: Tx, taskIds: string[], now = new Date()) {
  if (!taskIds.length) return;
  await tx
    .update(slaTimers)
    .set({
      status: "met",
      breachCount: sql`greatest(${slaTimers.breachCount}, case when ${slaTimers.dueAt} < ${now} then 1 else 0 end)`,
      firstBreachedAt: sql`coalesce(${slaTimers.firstBreachedAt}, case when ${slaTimers.dueAt} < ${now} then ${slaTimers.dueAt} end)`,
      updatedAt: now,
    })
    .where(and(inArray(slaTimers.taskId, taskIds), eq(slaTimers.status, "running")));
}

/**
 * SLA check (SPEC 6.1): the first missed deadline escalates the task to the owner's manager
 * role and gives them a new deadline; a second miss raises an exception.
 */
defineJob("workflow.sla_check", "Escalate missed task deadlines; raise an exception on a second miss", async (tx) => {
  const now = new Date();
  const cfg = await workflowConfig(tx, now);
  const due = await tx
    .select({ timer: slaTimers, task: tasks })
    .from(slaTimers)
    .innerJoin(tasks, eq(tasks.id, slaTimers.taskId))
    .where(and(eq(slaTimers.status, "running"), lt(slaTimers.dueAt, now)))
    .for("update", { of: slaTimers, skipLocked: true })
    .limit(500);
  let escalated = 0;
  let exceptionsRaised = 0;
  let closed = 0;
  for (const { timer, task } of due) {
    if (task.status !== "open") {
      if (task.status === "done") await closeTimersTx(tx, [task.id], task.completedAt ?? now);
      else await tx.update(slaTimers).set({ status: "cancelled", updatedAt: now }).where(eq(slaTimers.id, timer.id));
      closed++;
      continue;
    }
    if (timer.breachCount === 0) {
      const role = cfg.escalationRoleFor(task.assigneeRole);
      const newDue = new Date(now.getTime() + cfg.escalation.after_breach_hours * 3_600_000);
      await tx
        .update(slaTimers)
        .set({ breachCount: 1, firstBreachedAt: now, escalatedToRole: role, escalatedAt: now, dueAt: newDue, updatedAt: now })
        .where(eq(slaTimers.id, timer.id));
      await writeAudit(tx, SYSTEM, {
        action: "sla.escalated",
        entityType: "task",
        entityId: task.id,
        after: { dealRef: task.dealRef, title: task.title, missedDueAt: timer.dueAt, escalatedToRole: role, newDueAt: newDue },
      });
      await notifyRole(tx, role, `Overdue task escalated to you: ${task.title}`, `The task "${task.title}"${task.dealRef ? ` on deal ${task.dealRef}` : ""} missed its deadline. It now needs to be done by ${newDue.toISOString()}, or it becomes a control exception. Open your task inbox to see it.`);
      // The owner's named manager hears too, not only the escalation role (role review COO-2).
      const manager = task.assigneeUserId ? await managerOf(tx, task.assigneeUserId, task.orgId) : null;
      if (manager) {
        await tx.insert(devOutbox).values({ channel: "email", recipient: manager.email.toLowerCase(), subject: `A task owned by ${manager.ownerName} missed its deadline`, body: `The task "${task.title}"${task.dealRef ? ` on deal ${task.dealRef}` : ""}, owned by ${manager.ownerName}, missed its deadline and was escalated to ${role.replace(/_/g, " ")}. It is now due by ${newDue.toISOString()}.` });
        await writeAudit(tx, SYSTEM, { action: "sla.manager_told", entityType: "task", entityId: task.id, after: { managerUserId: manager.id } });
      }
      escalated++;
    } else {
      const { exception } = await raiseException(tx, SYSTEM, {
        code: "SLA_BREACHED_TWICE",
        severity: "high",
        title: `Task missed its deadline twice: ${task.title}${task.dealRef ? ` (${task.dealRef})` : ""}`,
        entityType: "task",
        entityId: task.id,
        controlCode: "SLA-01",
        detail: { dealRef: task.dealRef, assigneeRole: task.assigneeRole, escalatedToRole: timer.escalatedToRole, firstBreachedAt: timer.firstBreachedAt },
        dedupeKey: `sla:${task.id}`,
      });
      await tx.update(slaTimers).set({ breachCount: 2, status: "breached", exceptionId: exception.id, updatedAt: now }).where(eq(slaTimers.id, timer.id));
      await writeAudit(tx, SYSTEM, { action: "sla.breached_twice", entityType: "task", entityId: task.id, after: { exceptionId: exception.id } });
      exceptionsRaised++;
    }
  }
  await recordControlRun(tx, {
    controlCode: "SLA-01",
    result: "pass",
    kind: "automated",
    notes: `Checked ${due.length} overdue timers: ${escalated} escalated, ${exceptionsRaised} exceptions raised, ${closed} closed`,
  });
  return { checked: due.length, escalated, exceptionsRaised, closed };
});

/** The active, named manager of a person in one organisation, if any. */
async function managerOf(tx: Tx, userId: string, orgId: string) {
  const owner = alias(authUser, "owner");
  const [row] = await tx
    .select({ id: authUser.id, email: authUser.email, status: authUser.status, ownerName: owner.name })
    .from(memberships)
    .innerJoin(authUser, eq(authUser.id, memberships.managerUserId))
    .innerJoin(owner, eq(owner.id, memberships.userId))
    .where(and(eq(memberships.userId, userId), eq(memberships.orgId, orgId), eq(memberships.status, "active"), isNotNull(memberships.managerUserId)))
    .limit(1);
  return row && row.status === "active" ? row : null;
}
