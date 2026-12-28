import type { OrgType } from "@msme/db/schema";
import { PERMISSIONS, ROLES, type Permission, type RoleKey } from "./catalog";
import { checkSod, type SodFacts } from "./sod";

export const STEP_UP_WINDOW_MS = 10 * 60 * 1000;

export interface MembershipFact {
  orgId: string;
  orgType: OrgType;
  roleKey: RoleKey;
  approvalLimitPaise?: bigint | null;
}

export interface Principal {
  userId: string;
  activeOrgId: string;
  activeOrgType: OrgType;
  memberships: MembershipFact[];
  mfaVerifiedAt: Date | null;
  /** Role → permissions, loaded from role_permissions (changes go through maker and checker). */
  rolePermissions: ReadonlyMap<string, ReadonlySet<string>>;
  /** Set while a support user is in read-only view-as mode. */
  viewAsReadOnly?: boolean;
}

export interface ResourceFacts extends SodFacts {
  /** Organisation that owns the resource. */
  orgId?: string | null;
  /** Credit amount for delegation-of-authority checks. */
  amountPaise?: bigint | null;
  /** Organisations assigned to work on the resource (agency assignment). */
  assignedOrgIds?: string[];
  /** Lender deal room grant (M10): must exist and be unexpired. */
  dealRoomGrantExpiresAt?: Date | null;
}

export type DenyCode = "NO_PERMISSION" | "WRONG_ORG" | "OVER_LIMIT" | "NOT_ASSIGNED" | "NO_GRANT" | "SOD" | "STEP_UP_REQUIRED" | "READ_ONLY";

export type Decision =
  | { allowed: true }
  | { allowed: false; code: DenyCode; reason: string; rule?: string };

export class AuthzError extends Error {
  constructor(
    public readonly code: DenyCode,
    message: string,
    public readonly permission: Permission,
    public readonly rule?: string,
  ) {
    super(message);
    this.name = "AuthzError";
  }
}

const READ_PERMS = new Set<string>(["deal.view", "borrower.view", "user.view", "config.view", "audit.read", "security.view", "system.health.view", "task.view", "deal_room.view", "role.matrix.view", "admin.access", "audit.verify", "control.view", "consent.view", "lender.view", "lender.profile.view", "mis.view", "partner.view"]);

export function rolesInActiveOrg(p: Principal): MembershipFact[] {
  return p.memberships.filter((m) => m.orgId === p.activeOrgId);
}

export function evaluate(p: Principal, permission: Permission, resource: ResourceFacts = {}, now = new Date()): Decision {
  if (p.viewAsReadOnly && !READ_PERMS.has(permission)) {
    return { allowed: false, code: "READ_ONLY", reason: "View-as mode is read-only" };
  }
  const active = rolesInActiveOrg(p);
  // 1. A role in the active organisation grants the permission, and the role belongs to that org type.
  const granting = active.filter(
    (m) => ROLES[m.roleKey]?.orgType === p.activeOrgType && p.rolePermissions.get(m.roleKey)?.has(permission),
  );
  if (granting.length === 0) {
    return { allowed: false, code: "NO_PERMISSION", reason: `Your role does not allow ${permission}` };
  }
  // 2. The resource belongs to an organisation the user can act in.
  if (resource.orgId && p.activeOrgType !== "platform" && resource.orgId !== p.activeOrgId) {
    return { allowed: false, code: "WRONG_ORG", reason: "This record belongs to another organisation" };
  }
  if (resource.dealRoomGrantExpiresAt !== undefined && p.activeOrgType === "lender") {
    if (!resource.dealRoomGrantExpiresAt || resource.dealRoomGrantExpiresAt.getTime() <= now.getTime()) {
      return { allowed: false, code: "NO_GRANT", reason: "Your organisation has no current access to this deal room" };
    }
  }
  // 3. Attribute rules.
  if (resource.assignedOrgIds && p.activeOrgType === "agency" && !resource.assignedOrgIds.includes(p.activeOrgId)) {
    return { allowed: false, code: "NOT_ASSIGNED", reason: "This file is not assigned to your organisation" };
  }
  // Delegation of authority applies to single approvers. Committee votes have no individual limit:
  // the committee exists for amounts above every approver's limit (SPEC 5.3, credit.doa_limits).
  if (permission === "memo.approve") {
    if (resource.amountPaise == null) {
      // Fail closed: an approval checked without the deal amount could skip the limit.
      return { allowed: false, code: "OVER_LIMIT", reason: "The amount could not be checked against your delegated approval limit" };
    }
    const limit = granting.reduce<bigint | null>((max, m) => {
      const l = m.approvalLimitPaise ?? null;
      if (l == null) return max;
      return max == null || l > max ? l : max;
    }, null);
    if (limit == null || resource.amountPaise > limit) {
      return { allowed: false, code: "OVER_LIMIT", reason: "The amount is above your delegated approval limit" };
    }
  }
  // 4. Segregation of duties.
  const sod = checkSod(permission, p.userId, resource);
  if (sod) return { allowed: false, code: "SOD", reason: sod.reason, rule: sod.rule };
  // 5. Step-up authentication for sensitive actions.
  if (PERMISSIONS[permission].stepUp) {
    if (!p.mfaVerifiedAt || now.getTime() - p.mfaVerifiedAt.getTime() > STEP_UP_WINDOW_MS) {
      return { allowed: false, code: "STEP_UP_REQUIRED", reason: "Confirm with your second factor to continue" };
    }
  }
  return { allowed: true };
}

/** Throws AuthzError when denied. Callers log the denial (see core/context). */
export function requirePermission(p: Principal, permission: Permission, resource: ResourceFacts = {}, now = new Date()): void {
  const d = evaluate(p, permission, resource, now);
  if (!d.allowed) throw new AuthzError(d.code, d.reason, permission, d.rule);
}

export function can(p: Principal, permission: Permission, resource: ResourceFacts = {}, now = new Date()): boolean {
  return evaluate(p, permission, resource, now).allowed;
}

/** True when the role grants the permission without considering step-up or resource facts. */
export function hasPermissionInActiveOrg(p: Principal, permission: Permission): boolean {
  // Same role test as evaluate(): the role must belong to the active organisation's type.
  return rolesInActiveOrg(p).some((m) => ROLES[m.roleKey]?.orgType === p.activeOrgType && p.rolePermissions.get(m.roleKey)?.has(permission));
}

/** Namespaced form used across the codebase: authz.require(principal, permission, resource). */
export const authz = { require: requirePermission, can, evaluate };
