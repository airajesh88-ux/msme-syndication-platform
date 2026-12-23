import { and, eq, inArray } from "drizzle-orm";
import { PERMISSIONS, READ_ONLY_PERMISSIONS, ROLES, type Permission, type RoleKey } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { permissions, rolePermissions, roles } from "@msme/db";
import { z } from "zod";
import { createChangeRequestTx, registerChangeType } from "../change-requests";
import { act, actorOf, DomainError, invalidateRoleCache, type RequestContext } from "../context";

export async function getRoleMatrix(ctx: RequestContext) {
  return act(ctx, "role.matrix.view", {}, async (tx) => {
    const [rs, ps, rp] = await Promise.all([tx.select().from(roles), tx.select().from(permissions), tx.select().from(rolePermissions)]);
    return { roles: rs, permissions: ps, grants: rp.map((g) => `${g.roleKey}:${g.permissionKey}`) };
  });
}

const changeSchema = z.object({
  roleKey: z.string(),
  add: z.array(z.string()).default([]),
  remove: z.array(z.string()).default([]),
  reason: z.string().trim().min(5).max(500),
});

function validateMatrixChange(roleKey: string, add: string[], remove: string[]) {
  const role = ROLES[roleKey as RoleKey];
  if (!role) throw new DomainError("BAD_ROLE", "Unknown role");
  if (roleKey === "super_admin") throw new DomainError("BAD_ROLE", "The break-glass role cannot be changed");
  for (const p of [...add, ...remove]) if (!(p in PERMISSIONS)) throw new DomainError("BAD_PERMISSION", `Unknown permission ${p}`);
  if ("readOnly" in role && role.readOnly) {
    const bad = add.filter((p) => !READ_ONLY_PERMISSIONS.includes(p as Permission));
    if (bad.length) throw new DomainError("READ_ONLY_ROLE", `${role.name} is read-only and cannot get: ${bad.join(", ")}`);
  }
  if (add.length + remove.length === 0) throw new DomainError("EMPTY", "Nothing to change");
}

/** Proposes a role mapping change; applied only after a different checker approves (SPEC 5.4). */
export async function proposeRoleMatrixChange(ctx: RequestContext, raw: z.input<typeof changeSchema>) {
  const input = changeSchema.parse(raw);
  validateMatrixChange(input.roleKey, input.add, input.remove);
  return act(ctx, "role.matrix.change", {}, (tx) =>
    createChangeRequestTx(tx, ctx, {
      type: "role_matrix.change",
      summary: `Change ${ROLES[input.roleKey as RoleKey].name}: +${input.add.length} / -${input.remove.length} permissions`,
      payload: { roleKey: input.roleKey, add: input.add, remove: input.remove },
      reason: input.reason,
    }),
  );
}

registerChangeType("role_matrix.change", {
  maker: "role.matrix.change",
  apply: async (tx, p: { roleKey: string; add: string[]; remove: string[] }, cr, ctx) => {
    validateMatrixChange(p.roleKey, p.add, p.remove);
    // A checker cannot widen their own access through the matrix.
    if (ctx.principal.memberships.some((m) => m.roleKey === p.roleKey) && p.add.length) {
      throw new DomainError("SOD", "You hold this role, so someone else must approve adding permissions to it");
    }
    const before = (await tx.select().from(rolePermissions).where(eq(rolePermissions.roleKey, p.roleKey))).map((r) => r.permissionKey);
    if (p.add.length) await tx.insert(rolePermissions).values(p.add.map((k) => ({ roleKey: p.roleKey, permissionKey: k, changeRequestId: cr.id }))).onConflictDoNothing();
    if (p.remove.length) await tx.delete(rolePermissions).where(and(eq(rolePermissions.roleKey, p.roleKey), inArray(rolePermissions.permissionKey, p.remove)));
    const after = (await tx.select().from(rolePermissions).where(eq(rolePermissions.roleKey, p.roleKey))).map((r) => r.permissionKey);
    await writeAudit(tx, actorOf(ctx), { action: "role_matrix.changed", entityType: "role", entityId: p.roleKey, before, after });
    invalidateRoleCache();
    return { before: before.length, after: after.length };
  },
});
