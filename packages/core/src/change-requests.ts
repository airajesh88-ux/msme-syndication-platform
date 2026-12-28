import { and, desc, eq } from "drizzle-orm";
import { ALT_CHECKER_PERMISSION, CHECKER_PERMISSION, hasPermissionInActiveOrg, type Permission } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { changeRequests, type Tx } from "@msme/db";
import { withTenant } from "@msme/db";
import { act, actorOf, DomainError, tenantOf, type RequestContext } from "./context";

/**
 * Generic maker and checker (SPEC 9). A change is proposed by a maker, and applied
 * only when a different person with the checker permission approves it.
 */
export type Applier = (tx: Tx, payload: any, cr: typeof changeRequests.$inferSelect, ctx: RequestContext) => Promise<unknown>;

const appliers = new Map<string, Applier>();
const rejecters = new Map<string, Applier>();
const makerPermission = new Map<string, Permission>();

export function registerChangeType(type: string, opts: { maker: Permission; apply: Applier; onReject?: Applier }) {
  if (!CHECKER_PERMISSION[type]) throw new Error(`No checker permission defined for ${type}`);
  appliers.set(type, opts.apply);
  if (opts.onReject) rejecters.set(type, opts.onReject);
  makerPermission.set(type, opts.maker);
}

/** Creates the request inside an existing transaction (the caller already authorised the maker). */
export async function createChangeRequestTx(
  tx: Tx,
  ctx: RequestContext,
  input: { type: string; orgId?: string | null; summary: string; payload: unknown; reason: string; targetUserId?: string | null },
) {
  if (!appliers.has(input.type)) throw new DomainError("UNKNOWN_CHANGE_TYPE", `Unknown change type ${input.type}`);
  if (input.reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Give a reason for the change");
  const [cr] = await tx
    .insert(changeRequests)
    .values({
      type: input.type,
      orgId: input.orgId ?? null,
      summary: input.summary,
      payload: { ...(input.payload as object), targetUserId: input.targetUserId ?? null },
      makerId: ctx.principal.userId,
      makerReason: input.reason.trim(),
      createdBy: ctx.principal.userId,
      updatedBy: ctx.principal.userId,
    })
    .returning();
  await writeAudit(tx, actorOf(ctx), { action: "change_request.created", entityType: "change_request", entityId: cr!.id, after: cr });
  return cr!;
}

async function loadPending(tx: Tx, id: string) {
  const [cr] = await tx.select().from(changeRequests).where(eq(changeRequests.id, id)).for("update");
  if (!cr) throw new DomainError("NOT_FOUND", "Change request not found");
  if (cr.status !== "pending") throw new DomainError("NOT_PENDING", `This change request is already ${cr.status}`);
  return cr;
}

/**
 * The permission the checker is evaluated against. A few types also accept a second permission
 * (ALT_CHECKER_PERMISSION), used only when the person does not hold the usual one.
 */
export function checkerPermissionFor(ctx: RequestContext, type: string): Permission {
  const usual = CHECKER_PERMISSION[type]!;
  const alt = ALT_CHECKER_PERMISSION[type];
  if (alt && !hasPermissionInActiveOrg(ctx.principal, usual) && hasPermissionInActiveOrg(ctx.principal, alt)) return alt;
  return usual;
}

export async function approveChangeRequest(ctx: RequestContext, id: string, comment: string) {
  // Resolve the type first so the right checker permission is evaluated.
  const type = await withTenant(tenantOf(ctx), async (tx) => (await loadPending(tx, id)).type);
  const checkerPerm = checkerPermissionFor(ctx, type);
  return act(
    ctx,
    checkerPerm,
    async (tx) => {
      const cr = await loadPending(tx, id);
      const payload = cr.payload as { targetUserId?: string | null };
      return { makerId: cr.makerId, targetUserId: payload.targetUserId ?? null, orgId: cr.orgId };
    },
    async (tx) => {
      const cr = await loadPending(tx, id);
      if (cr.makerId === ctx.principal.userId) throw new DomainError("SOD", "You proposed this change, so someone else must check it");
      const apply = appliers.get(cr.type);
      if (!apply) throw new DomainError("UNKNOWN_CHANGE_TYPE", `No handler for ${cr.type}`);
      const result = await apply(tx, cr.payload, cr, ctx);
      const [done] = await tx
        .update(changeRequests)
        .set({
          status: "approved",
          checkerId: ctx.principal.userId,
          checkerComment: comment,
          decidedAt: new Date(),
          appliedAt: new Date(),
          result: (result ?? null) as object | null,
          updatedBy: ctx.principal.userId,
          updatedAt: new Date(),
          version: cr.version + 1,
        })
        .where(and(eq(changeRequests.id, id), eq(changeRequests.version, cr.version)))
        .returning();
      if (!done) throw new DomainError("CONFLICT", "The change request changed while you were approving it");
      await writeAudit(tx, actorOf(ctx), { action: "change_request.approved", entityType: "change_request", entityId: id, before: cr, after: { ...done, checkerPermission: checkerPerm } });
      return done;
    },
  );
}

export async function rejectChangeRequest(ctx: RequestContext, id: string, comment: string) {
  if (comment.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Give a reason for rejecting");
  const type = await withTenant(tenantOf(ctx), async (tx) => (await loadPending(tx, id)).type);
  return act(
    ctx,
    checkerPermissionFor(ctx, type),
    async (tx) => {
      const cr = await loadPending(tx, id);
      return { makerId: cr.makerId, targetUserId: (cr.payload as { targetUserId?: string | null }).targetUserId ?? null, orgId: cr.orgId };
    },
    async (tx) => {
      const cr = await loadPending(tx, id);
      await rejecters.get(cr.type)?.(tx, cr.payload, cr, ctx);
      const [done] = await tx
        .update(changeRequests)
        .set({ status: "rejected", checkerId: ctx.principal.userId, checkerComment: comment, decidedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: cr.version + 1 })
        .where(eq(changeRequests.id, id))
        .returning();
      await writeAudit(tx, actorOf(ctx), { action: "change_request.rejected", entityType: "change_request", entityId: id, before: cr, after: done });
      return done!;
    },
  );
}

export async function cancelChangeRequest(ctx: RequestContext, id: string) {
  return withTenant(tenantOf(ctx), async (tx) => {
    const cr = await loadPending(tx, id);
    if (cr.makerId !== ctx.principal.userId) throw new DomainError("NOT_MAKER", "Only the maker can cancel a change request");
    await rejecters.get(cr.type)?.(tx, cr.payload, cr, ctx);
    const [done] = await tx
      .update(changeRequests)
      .set({ status: "cancelled", decidedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: cr.version + 1 })
      .where(eq(changeRequests.id, id))
      .returning();
    await writeAudit(tx, actorOf(ctx), { action: "change_request.cancelled", entityType: "change_request", entityId: id, before: cr, after: done });
    return done!;
  });
}

/**
 * Console users see every request. A maker without console access (for example a credit
 * head proposing a credit-policy change) sees only the requests they raised.
 */
export async function listChangeRequests(ctx: RequestContext, status?: string) {
  const console = hasPermissionInActiveOrg(ctx.principal, "admin.access");
  const statusFilter = status ? eq(changeRequests.status, status as never) : undefined;
  return act(ctx, console ? "admin.access" : "config.change", {}, (tx) =>
    tx
      .select()
      .from(changeRequests)
      .where(console ? statusFilter : and(eq(changeRequests.makerId, ctx.principal.userId), statusFilter))
      .orderBy(desc(changeRequests.createdAt))
      .limit(200),
  );
}
