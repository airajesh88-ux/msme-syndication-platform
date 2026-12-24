import { and, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { writeAudit, writeDataAccess } from "@msme/audit";
import { authUser, dataRequests, deals, devOutbox, grievances, memberships, organizations, SYSTEM_CONTEXT, tasks, viewAsGrants, withTenant, workflowInstances } from "@msme/db";
import { act, actorOf, DomainError, type RequestContext } from "../context";

const MINUTES = 30;
const startSchema = z.object({ targetUserId: z.string().uuid(), reason: z.string().trim().min(15, "Say why you need to see this account (at least 15 characters)").max(1000) });

/**
 * Support starts a read-only view of an external user's account for 30 minutes, with a reason
 * (SPEC 5.2, role review CMP-6). The user is emailed. Staff accounts cannot be viewed.
 * The view is a summary read with the platform's access, so nothing is done in the user's name.
 */
export async function startViewAs(ctx: RequestContext, raw: z.input<typeof startSchema>) {
  const input = startSchema.parse(raw);
  if (input.targetUserId === ctx.principal.userId) throw new DomainError("INVALID", "You cannot view your own account this way");
  return act(ctx, "view_as.start", { targetUserId: input.targetUserId }, async (tx) => {
    const [target] = await tx.select({ id: authUser.id, email: authUser.email, name: authUser.name, status: authUser.status }).from(authUser).where(eq(authUser.id, input.targetUserId));
    if (!target || target.status !== "active") throw new DomainError("NOT_FOUND", "No active user with that id");
    const ms = await tx.select({ roleKey: memberships.roleKey, orgType: organizations.type }).from(memberships).innerJoin(organizations, eq(organizations.id, memberships.orgId)).where(and(eq(memberships.userId, target.id), eq(memberships.status, "active")));
    if (!ms.length) throw new DomainError("NOT_FOUND", "This user has no active role");
    if (ms.some((m) => m.orgType === "platform")) throw new DomainError("NOT_ALLOWED", "Staff accounts cannot be viewed this way");
    const now = new Date();
    await tx.update(viewAsGrants).set({ endedAt: now }).where(and(eq(viewAsGrants.supportUserId, ctx.principal.userId), isNull(viewAsGrants.endedAt)));
    const [g] = await tx.insert(viewAsGrants).values({ supportUserId: ctx.principal.userId, targetUserId: target.id, reason: input.reason, expiresAt: new Date(now.getTime() + MINUTES * 60_000) }).returning();
    await tx.insert(devOutbox).values({ channel: "email", recipient: target.email.toLowerCase(), subject: "Arranger support is looking at your account", body: `A member of our support team opened a read-only view of your account at ${now.toISOString().slice(0, 16).replace("T", " ")} UTC for up to ${MINUTES} minutes. The reason they gave: ${input.reason} They cannot change anything or act for you. If you did not ask for help, raise a complaint from the Complaints page.` });
    await writeAudit(tx, actorOf(ctx), { action: "view_as.started", entityType: "user", entityId: target.id, after: { grantId: g!.id, reason: input.reason, expiresAt: g!.expiresAt.toISOString() } });
    return g!;
  });
}

export async function endViewAs(ctx: RequestContext, grantId: string) {
  return act(ctx, "view_as.start", {}, async (tx) => {
    const [g] = await tx.select().from(viewAsGrants).where(and(eq(viewAsGrants.id, grantId), eq(viewAsGrants.supportUserId, ctx.principal.userId)));
    if (!g) throw new DomainError("NOT_FOUND", "Not found");
    if (!g.endedAt) await tx.update(viewAsGrants).set({ endedAt: new Date() }).where(eq(viewAsGrants.id, g.id));
    await writeAudit(tx, actorOf(ctx), { action: "view_as.ended", entityType: "user", entityId: g.targetUserId, after: { grantId: g.id } });
    return { ok: true };
  });
}

/** What the user sees, summarised, while the support person's grant is open. Each look is logged. */
export async function viewAsSnapshot(ctx: RequestContext, grantId: string) {
  const g = await act(ctx, "view_as.start", {}, async (tx) => {
    const [row] = await tx.select().from(viewAsGrants).where(and(eq(viewAsGrants.id, grantId), eq(viewAsGrants.supportUserId, ctx.principal.userId), isNull(viewAsGrants.endedAt), gt(viewAsGrants.expiresAt, new Date())));
    if (!row) throw new DomainError("EXPIRED", "This view has ended or expired. Start a new one with a reason.");
    return row;
  });
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [user] = await tx.select({ id: authUser.id, name: authUser.name, email: authUser.email, twoFactorEnabled: authUser.twoFactorEnabled, lockedUntil: authUser.lockedUntil }).from(authUser).where(eq(authUser.id, g.targetUserId));
    const ms = await tx.select({ orgId: memberships.orgId, orgName: organizations.name, orgType: organizations.type, roleKey: memberships.roleKey }).from(memberships).innerJoin(organizations, eq(organizations.id, memberships.orgId)).where(and(eq(memberships.userId, g.targetUserId), eq(memberships.status, "active")));
    const orgIds = [...new Set(ms.map((m) => m.orgId))];
    const openTasks = orgIds.length ? await tx.select({ title: tasks.title, dueAt: tasks.dueAt, dealRef: tasks.dealRef, assigneeRole: tasks.assigneeRole }).from(tasks).where(and(inArray(tasks.orgId, orgIds), eq(tasks.status, "open"))).orderBy(tasks.dueAt).limit(50) : [];
    const theirDeals = orgIds.length ? await tx.select({ code: deals.code, name: deals.name, state: workflowInstances.state }).from(deals).innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id))).where(inArray(deals.borrowerOrgId, orgIds)).orderBy(desc(deals.createdAt)).limit(50) : [];
    const complaints = orgIds.length ? await tx.select({ ref: grievances.ref, status: grievances.status, dueAt: grievances.dueAt }).from(grievances).where(inArray(grievances.orgId, orgIds)).orderBy(desc(grievances.createdAt)).limit(20) : [];
    const requests = orgIds.length ? await tx.select({ ref: dataRequests.ref, kind: dataRequests.kind, status: dataRequests.status }).from(dataRequests).where(and(inArray(dataRequests.orgId, orgIds), ne(dataRequests.status, "completed"))).limit(20) : [];
    for (const orgId of orgIds) await writeDataAccess(tx, actorOf(ctx), { targetOrgId: orgId, entityType: "user", entityId: g.targetUserId, purpose: `support.view_as: ${g.reason}`.slice(0, 200) });
    return { grant: { id: g.id, reason: g.reason, expiresAt: g.expiresAt }, user: user ?? null, memberships: ms, tasks: openTasks, deals: theirDeals, complaints, dataRequests: requests };
  });
}
