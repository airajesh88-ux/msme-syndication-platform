import { aliasedTable, and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { ROLES, rolesInActiveOrg, type RoleKey } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { authUser, deals, organizations, slaTimers, tasks, workflowInstances, type Tx } from "@msme/db";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";

const myRoles = (ctx: RequestContext) => rolesInActiveOrg(ctx.principal).map((m) => m.roleKey as string);

/** Task inbox for staff, borrowers, lenders and agencies (SPEC 6, module 18). RLS keeps it to the user's organisation. */
export async function taskInbox(ctx: RequestContext) {
  return read(ctx, "task.view", async (tx) => {
    const roles = myRoles(ctx);
    const assignee = aliasedTable(authUser, "assignee");
    const base = () =>
      tx
        .select({ task: tasks, timer: slaTimers, assigneeName: assignee.name })
        .from(tasks)
        .leftJoin(slaTimers, eq(slaTimers.taskId, tasks.id))
        .leftJoin(assignee, eq(assignee.id, tasks.assigneeUserId));
    const mine = await base()
      .where(
        and(
          eq(tasks.status, "open"),
          eq(tasks.orgId, ctx.principal.activeOrgId),
          or(eq(tasks.assigneeUserId, ctx.principal.userId), and(isNull(tasks.assigneeUserId), inArray(tasks.assigneeRole, roles.length ? roles : ["-"]))),
        ),
      )
      .orderBy(asc(tasks.dueAt))
      .limit(200);
    const escalated =
      ctx.principal.activeOrgType === "platform" && roles.length
        ? await base()
            .where(and(eq(tasks.status, "open"), inArray(slaTimers.escalatedToRole, roles)))
            .orderBy(asc(tasks.dueAt))
            .limit(100)
        : [];
    const done = await base()
      .where(and(eq(tasks.completedBy, ctx.principal.userId), eq(tasks.status, "done")))
      .orderBy(desc(tasks.completedAt))
      .limit(10);
    return { mine, escalated, done, roles };
  });
}

type TaskRow = typeof tasks.$inferSelect;

async function taskForUpdate(tx: Tx, id: string) {
  const [t] = await tx.select().from(tasks).where(eq(tasks.id, id)).for("update");
  if (!t) throw new DomainError("NOT_FOUND", "Task not found");
  return t;
}

async function escalatedTo(tx: Tx, taskId: string) {
  const [timer] = await tx.select({ role: slaTimers.escalatedToRole }).from(slaTimers).where(eq(slaTimers.taskId, taskId));
  return timer?.role ?? null;
}

/** Who may work a task: its assignee, anyone holding its role while unclaimed, or the person it was escalated to. */
async function mayWork(ctx: RequestContext, tx: Tx, t: TaskRow) {
  const roles = myRoles(ctx);
  if (t.orgId === ctx.principal.activeOrgId) {
    if (t.assigneeUserId === ctx.principal.userId) return true;
    if (!t.assigneeUserId && roles.includes(t.assigneeRole)) return true;
  }
  if (ctx.principal.activeOrgType === "platform") {
    const role = await escalatedTo(tx, t.id);
    if (role && roles.includes(role)) return true;
  }
  return false;
}

export async function claimTask(ctx: RequestContext, taskId: string) {
  return act(ctx, "task.view", {}, async (tx) => {
    const t = await taskForUpdate(tx, taskId);
    if (t.status !== "open") throw new DomainError("CLOSED", "This task is already closed");
    if (t.assigneeUserId) throw new DomainError("TAKEN", t.assigneeUserId === ctx.principal.userId ? "This task is already yours" : "Someone else has taken this task");
    if (!(await mayWork(ctx, tx, t))) throw new DomainError("NOT_YOURS", "This task is for another role or organisation");
    await tx.update(tasks).set({ assigneeUserId: ctx.principal.userId, updatedAt: new Date(), updatedBy: ctx.principal.userId, version: t.version + 1 }).where(eq(tasks.id, t.id));
    await writeAudit(tx, actorOf(ctx), { action: "task.claimed", entityType: "task", entityId: t.id });
    return { ok: true };
  });
}

export async function releaseTask(ctx: RequestContext, taskId: string) {
  return act(ctx, "task.view", {}, async (tx) => {
    const t = await taskForUpdate(tx, taskId);
    if (t.status !== "open" || t.assigneeUserId !== ctx.principal.userId) throw new DomainError("NOT_YOURS", "Only the person who took this task can hand it back");
    await tx.update(tasks).set({ assigneeUserId: null, updatedAt: new Date(), updatedBy: ctx.principal.userId, version: t.version + 1 }).where(eq(tasks.id, t.id));
    await writeAudit(tx, actorOf(ctx), { action: "task.released", entityType: "task", entityId: t.id });
    return { ok: true };
  });
}

/** Tasks that finish only when their own action happens (for example signing the letter), never by "Mark done". */
export const ACTION_COMPLETED_TASKS = ["sign_mandate", "upload_financials", "promoter_kyc"];

const completeSchema = z.object({ taskId: z.string().uuid(), note: z.string().trim().min(3, "Write a short note on what was done").max(2000) });

export async function completeTask(ctx: RequestContext, raw: z.input<typeof completeSchema>) {
  const input = completeSchema.parse(raw);
  return act(ctx, "task.view", {}, async (tx) => {
    const t = await taskForUpdate(tx, input.taskId);
    if (t.status !== "open") throw new DomainError("CLOSED", "This task is already closed");
    if (!(await mayWork(ctx, tx, t))) throw new DomainError("NOT_YOURS", "This task is for another role or organisation");
    if (t.templateKey && ACTION_COMPLETED_TASKS.includes(t.templateKey)) throw new DomainError("ACTION_NEEDED", "This task finishes when you do it on its own page");
    const now = new Date();
    await tx
      .update(tasks)
      .set({ status: "done", completedAt: now, completedBy: ctx.principal.userId, completionNote: input.note, assigneeUserId: t.assigneeUserId ?? ctx.principal.userId, updatedAt: now, updatedBy: ctx.principal.userId, version: t.version + 1 })
      .where(eq(tasks.id, t.id));
    // A timer already breached stays breached: finishing late is still late.
    await tx.update(slaTimers).set({ status: "met", updatedAt: now }).where(and(eq(slaTimers.taskId, t.id), eq(slaTimers.status, "running")));
    await writeAudit(tx, actorOf(ctx), { action: "task.completed", entityType: "task", entityId: t.id, after: { dealRef: t.dealRef, title: t.title, late: t.dueAt < now } });
    return { ok: true, late: t.dueAt < now };
  });
}

const addSchema = z.object({
  dealId: z.string().uuid(),
  orgId: z.string().uuid(),
  role: z.string(),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(2000).optional(),
  dueHours: z.coerce.number().int().min(1).max(24 * 90),
  required: z.boolean().default(false),
});

/** Ad-hoc task on a deal, for staff, the borrower, a lender or an agency. */
export async function addDealTask(ctx: RequestContext, raw: z.input<typeof addSchema>) {
  const input = addSchema.parse(raw);
  return act(ctx, "task.assign", {}, async (tx) => {
    const [row] = await tx
      .select({ deal: deals, wf: workflowInstances })
      .from(deals)
      .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
      .where(eq(deals.id, input.dealId));
    if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, input.orgId));
    if (!org || org.status !== "active") throw new DomainError("BAD_ORG", "Choose an active organisation");
    if (org.type === "borrower" && org.id !== row.deal.borrowerOrgId) throw new DomainError("BAD_ORG", "Borrower tasks can only go to this deal's borrower");
    if (org.type === "partner") throw new DomainError("BAD_ORG", "Referral partners do not work deal tasks");
    const role = ROLES[input.role as RoleKey];
    if (!role || role.orgType !== org.type) throw new DomainError("BAD_ROLE", "That role does not belong to this kind of organisation");
    const dueAt = new Date(Date.now() + input.dueHours * 3_600_000);
    const [task] = await tx
      .insert(tasks)
      .values({
        orgId: org.id,
        dealId: row.deal.id,
        dealRef: row.deal.code,
        workflowState: row.wf.state,
        title: input.title,
        description: input.description || null,
        assigneeRole: input.role,
        required: input.required,
        dueAt,
        createdBy: ctx.principal.userId,
      })
      .returning();
    await tx.insert(slaTimers).values({ taskId: task!.id, orgId: org.id, dueAt });
    await writeAudit(tx, actorOf(ctx), { action: "task.created", entityType: "task", entityId: task!.id, after: { dealRef: row.deal.code, orgId: org.id, role: input.role, title: input.title, required: input.required, dueAt } });
    return task!;
  });
}

/** Organisations a deal task can go to: staff, the deal's borrower, lenders and agencies. */
export async function taskTargets(ctx: RequestContext, dealId: string) {
  return read(ctx, "task.assign", async (tx) => {
    const [deal] = await tx.select({ borrowerOrgId: deals.borrowerOrgId }).from(deals).where(eq(deals.id, dealId));
    const orgs = await tx
      .select({ id: organizations.id, name: organizations.name, type: organizations.type })
      .from(organizations)
      .where(and(eq(organizations.status, "active"), sql`${organizations.type} <> 'partner'`))
      .orderBy(asc(organizations.type), asc(organizations.name));
    return orgs
      .filter((o) => o.type !== "borrower" || o.id === deal?.borrowerOrgId)
      .map((o) => ({ ...o, roles: Object.entries(ROLES).filter(([, r]) => r.orgType === o.type && r.permissions !== "*").map(([key, r]) => ({ key, name: r.name })) }));
  });
}
