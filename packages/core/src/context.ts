import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import {
  AuthzError,
  evaluate,
  STEP_UP_WINDOW_MS,
  type Permission,
  type Principal,
  type ResourceFacts,
  type RoleKey,
} from "@msme/authz";
import { writeAudit, writeDataAccess, type AuditActor } from "@msme/audit";
import { memberships, organizations, rolePermissions, withTenant, type OrgType, type TenantContext, type Tx } from "@msme/db";

export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

/** Everything a service needs to act for one signed-in user in one organisation. */
export interface RequestContext {
  principal: Principal;
  meta: RequestMeta;
}

export function tenantOf(ctx: RequestContext): TenantContext {
  return {
    userId: ctx.principal.userId,
    orgId: ctx.principal.activeOrgId,
    platform: ctx.principal.activeOrgType === "platform",
    requestId: ctx.meta.requestId ?? undefined,
  };
}

export function actorOf(ctx: RequestContext): AuditActor {
  return {
    userId: ctx.principal.userId,
    orgId: ctx.principal.activeOrgId,
    ip: ctx.meta.ip,
    userAgent: ctx.meta.userAgent,
    requestId: ctx.meta.requestId,
  };
}

let roleCache: { at: number; map: Map<string, Set<string>> } | null = null;
const ROLE_CACHE_MS = 30_000;

export function invalidateRoleCache() {
  roleCache = null;
}

async function loadRolePermissions(tx: Tx): Promise<Map<string, Set<string>>> {
  if (roleCache && Date.now() - roleCache.at < ROLE_CACHE_MS) return roleCache.map;
  const rows = await tx.select().from(rolePermissions);
  const map = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!map.has(r.roleKey)) map.set(r.roleKey, new Set());
    map.get(r.roleKey)!.add(r.permissionKey);
  }
  roleCache = { at: Date.now(), map };
  return map;
}

/** A membership with an end date (for example an inspector's) stops counting once it passes. */
const notExpired = () => or(isNull(memberships.expiresAt), gt(memberships.expiresAt, sql`now()`));

export interface UserOrg {
  orgId: string;
  orgName: string;
  orgType: OrgType;
  roles: RoleKey[];
}

/** Organisations the user has active memberships in (for the org switcher and sign-in rules). */
export async function listUserOrgs(userId: string): Promise<UserOrg[]> {
  return withTenant({ userId, orgId: null, platform: false }, async (tx) => {
    const rows = await tx
      .select({ orgId: memberships.orgId, roleKey: memberships.roleKey, orgName: organizations.name, orgType: organizations.type, orgStatus: organizations.status })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), notExpired()));
    const byOrg = new Map<string, UserOrg>();
    for (const r of rows) {
      if (r.orgStatus !== "active") continue;
      const e = byOrg.get(r.orgId) ?? { orgId: r.orgId, orgName: r.orgName, orgType: r.orgType, roles: [] };
      e.roles.push(r.roleKey as RoleKey);
      byOrg.set(r.orgId, e);
    }
    return [...byOrg.values()];
  });
}

export async function loadPrincipal(args: {
  userId: string;
  activeOrgId?: string | null;
  mfaVerifiedAt: Date | null;
}): Promise<Principal | null> {
  return withTenant({ userId: args.userId, orgId: args.activeOrgId ?? null, platform: false }, async (tx) => {
    const rows = await tx
      .select({ orgId: memberships.orgId, roleKey: memberships.roleKey, limit: memberships.approvalLimitPaise, orgType: organizations.type, orgStatus: organizations.status })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(and(eq(memberships.userId, args.userId), eq(memberships.status, "active"), notExpired()));
    const active = rows.filter((r) => r.orgStatus === "active");
    if (active.length === 0) return null;
    // Default org: platform first, otherwise the first membership.
    const chosen =
      active.find((r) => r.orgId === args.activeOrgId) ?? active.find((r) => r.orgType === "platform") ?? active[0]!;
    return {
      userId: args.userId,
      activeOrgId: chosen.orgId,
      activeOrgType: chosen.orgType,
      memberships: active.map((r) => ({ orgId: r.orgId, orgType: r.orgType, roleKey: r.roleKey as RoleKey, approvalLimitPaise: r.limit })),
      mfaVerifiedAt: args.mfaVerifiedAt,
      rolePermissions: await loadRolePermissions(tx),
    };
  });
}

/**
 * The one entry point for business actions: permission check (denials logged),
 * then the work in a tenant-scoped transaction. The callback writes its own audit
 * event for any change (SPEC 4.2, 13.3).
 */
export async function act<T>(
  ctx: RequestContext,
  permission: Permission,
  resource: ResourceFacts | ((tx: Tx) => Promise<ResourceFacts>),
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return withTenant(tenantOf(ctx), async (tx) => {
    const facts = typeof resource === "function" ? await resource(tx) : resource;
    const decision = evaluate(ctx.principal, permission, facts);
    if (!decision.allowed) {
      // Log the denial outside the (about to be rolled back) transaction.
      await logDenial(ctx, permission, decision.code, decision.reason, decision.rule);
      throw new AuthzError(decision.code, decision.reason, permission, decision.rule);
    }
    return fn(tx);
  });
}

/**
 * Exporting business data needs a fresh second factor (SPEC 5: step-up for exports), on top of the
 * export's own read permission. Throws STEP_UP_REQUIRED (logged) when the last check is too old.
 */
export async function requireStepUp(ctx: RequestContext, permission: Permission) {
  const at = ctx.principal.mfaVerifiedAt;
  if (!at || Date.now() - at.getTime() > STEP_UP_WINDOW_MS) {
    const reason = "Confirm with your second factor to export";
    await logDenial(ctx, permission, "STEP_UP_REQUIRED", reason);
    throw new AuthzError("STEP_UP_REQUIRED", reason, permission);
  }
}

export async function logDenial(ctx: RequestContext, permission: string, code: string, reason: string, rule?: string) {
  await withTenant(tenantOf(ctx), (tx) =>
    writeAudit(tx, actorOf(ctx), {
      action: "authz.denied",
      entityType: "permission",
      entityId: permission,
      after: { code, reason, rule: rule ?? null },
    }),
  );
}

/** Read-only work in the tenant scope (no permission needed beyond what the caller checked). */
export function read<T>(ctx: RequestContext, permission: Permission, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return act(ctx, permission, {}, fn);
}

export class DomainError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "DomainError";
  }
}

/**
 * SPEC 5.1: platform staff access to borrower data is logged as a data access event. Called by the
 * staff screens that show a borrower's company, people, data, underwriting, memo or monitoring.
 */
export async function logStaffAccess(tx: Tx, ctx: RequestContext, target: { orgId?: string | null; dealId?: string | null }, purpose: string) {
  if (ctx.principal.activeOrgType !== "platform") return;
  let orgId = target.orgId ?? null;
  if (!orgId && target.dealId) {
    const res = await tx.execute(sql`select borrower_org_id from deals where id = ${target.dealId}`);
    orgId = (res.rows[0] as { borrower_org_id?: string } | undefined)?.borrower_org_id ?? null;
  }
  if (!orgId) return;
  await writeDataAccess(tx, actorOf(ctx), { targetOrgId: orgId, entityType: target.dealId ? "deal" : "borrower", entityId: target.dealId ?? orgId, purpose });
}
