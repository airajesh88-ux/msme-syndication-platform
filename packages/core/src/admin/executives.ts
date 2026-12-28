import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { C_LEVEL_ROLE, hasPermissionInActiveOrg, ROLES, type Permission } from "@msme/authz";
import { authUser, changeRequests, invitations, memberships, organizations, withTenant } from "@msme/db";
import { createChangeRequestTx } from "../change-requests";
import { act, DomainError, read, tenantOf, type RequestContext } from "../context";

/**
 * C-level accounts. A C-level executive may approve borrower and lender sign-ups alone, so who
 * gets the role is held tighter than any other:
 *  - Only an existing C-level executive (permission executive.appoint) may propose another one.
 *  - While nobody holds the role yet, a platform admin may propose the first one (bootstrap).
 *  - Every appointment is a change request that a different person with user.role.approve
 *    (platform admin or risk and compliance) must approve, with a fresh second factor.
 *  - Nobody can propose themselves. The ordinary invite and role screens refuse this role, so
 *    this is the only way in. Removing the role applies at once, like any other removal.
 */

const proposeSchema = z.object({
  email: z.string().trim().toLowerCase().email("Give a full email address").max(254),
  name: z.string().trim().min(2, "Give the person's name").max(120),
  title: z.string().trim().min(2, "Give the title, for example CEO").max(60),
  reason: z.string().trim().min(5, "Write a reason of at least 5 characters").max(500),
});

async function activeCLevelCount(ctx: RequestContext) {
  return withTenant(tenantOf(ctx), async (tx) => {
    const r = await tx.execute<{ n: number }>(
      sql`select count(*)::int n from memberships m join auth_user u on u.id = m.user_id where m.role_key = ${C_LEVEL_ROLE} and m.status = 'active' and (m.expires_at is null or m.expires_at > now()) and u.status = 'active'`,
    );
    return r.rows[0]?.n ?? 0;
  });
}

/** Which permission a proposer needs right now: executive.appoint, or user.invite while nobody holds the role. */
async function proposerPermission(ctx: RequestContext): Promise<{ permission: Permission; bootstrap: boolean }> {
  const n = await activeCLevelCount(ctx);
  return n === 0 ? { permission: "user.invite", bootstrap: true } : { permission: "executive.appoint", bootstrap: false };
}

/** What the C-level accounts page shows, and whether this person may propose one. */
export async function cLevelOverview(ctx: RequestContext) {
  if (ctx.principal.activeOrgType !== "platform") throw new DomainError("FORBIDDEN", "Only platform staff manage C-level accounts");
  const { permission, bootstrap } = await proposerPermission(ctx);
  const canPropose = hasPermissionInActiveOrg(ctx.principal, permission);
  const viewPerm: Permission = hasPermissionInActiveOrg(ctx.principal, "executive.appoint") ? "executive.appoint" : "user.view";
  const data = await read(ctx, viewPerm, async (tx) => {
    const holders = await tx
      .select({ membershipId: memberships.id, userId: authUser.id, name: authUser.name, email: authUser.email, userStatus: authUser.status, since: memberships.createdAt, orgName: organizations.name })
      .from(memberships)
      .innerJoin(authUser, eq(authUser.id, memberships.userId))
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(and(eq(memberships.roleKey, C_LEVEL_ROLE), eq(memberships.status, "active")))
      .orderBy(desc(memberships.createdAt));
    const openInvites = await tx
      .select({ id: invitations.id, email: invitations.email, name: invitations.name, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt })
      .from(invitations)
      .where(and(eq(invitations.roleKey, C_LEVEL_ROLE), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())))
      .orderBy(desc(invitations.createdAt));
    const pending = await tx
      .select({ id: changeRequests.id, summary: changeRequests.summary, makerId: changeRequests.makerId, createdAt: changeRequests.createdAt, makerReason: changeRequests.makerReason })
      .from(changeRequests)
      .where(and(eq(changeRequests.status, "pending"), sql`${changeRequests.payload}->>'roleKey' = ${C_LEVEL_ROLE}`))
      .orderBy(desc(changeRequests.createdAt));
    return { holders, openInvites, pending };
  });
  return { ...data, canPropose, bootstrap, roleName: ROLES[C_LEVEL_ROLE].name };
}

/**
 * Proposes a C-level account for a person: a role for their existing account, or an invitation
 * if they have none yet. Either way it waits for a second person's approval under Admin > Approvals.
 */
export async function proposeExecutive(ctx: RequestContext, raw: z.input<typeof proposeSchema>) {
  const input = proposeSchema.parse(raw);
  if (ctx.principal.activeOrgType !== "platform") throw new DomainError("FORBIDDEN", "Only platform staff can propose a C-level account");
  const { permission, bootstrap } = await proposerPermission(ctx);
  return act(ctx, permission, {}, async (tx) => {
    const [me] = await tx.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, ctx.principal.userId));
    if (me?.email?.toLowerCase() === input.email) throw new DomainError("SOD", "You cannot propose yourself; another person must propose you");
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.principal.activeOrgId));
    if (!org || org.type !== "platform") throw new DomainError("BAD_ORG", "Switch to the platform organisation first");
    const label = `${input.title}, ${ROLES[C_LEVEL_ROLE].name}`;
    const reason = `${input.reason} (title: ${input.title}${bootstrap ? "; first C-level account, proposed by a platform admin" : ""})`;
    const [existingPending] = await tx
      .select({ id: changeRequests.id })
      .from(changeRequests)
      .where(and(eq(changeRequests.status, "pending"), sql`${changeRequests.payload}->>'roleKey' = ${C_LEVEL_ROLE}`, sql`lower(coalesce(${changeRequests.payload}->>'email', '')) = ${input.email}`));
    if (existingPending) throw new DomainError("DUPLICATE", "There is already a C-level request for this email waiting for approval");

    const [user] = await tx.select({ id: authUser.id, status: authUser.status, email: authUser.email }).from(authUser).where(sql`lower(${authUser.email}) = ${input.email}`);
    if (user) {
      if (user.id === ctx.principal.userId) throw new DomainError("SOD", "You cannot propose yourself; another person must propose you");
      if (user.status !== "active") throw new DomainError("INACTIVE", "That account is deactivated. Reactivate it first.");
      const [has] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, user.id), eq(memberships.orgId, org.id), eq(memberships.roleKey, C_LEVEL_ROLE), eq(memberships.status, "active")));
      if (has) throw new DomainError("DUPLICATE", "This person is already a C-level executive");
      const cr = await createChangeRequestTx(tx, ctx, {
        type: "membership.assign",
        orgId: org.id,
        summary: `Make ${input.name} (${input.email}) ${label} in ${org.name}`,
        payload: { userId: user.id, orgId: org.id, roleKey: C_LEVEL_ROLE, approvalLimitPaise: null, expiresAt: null, email: input.email },
        reason,
        targetUserId: user.id,
      });
      return { status: "pending_approval" as const, changeRequestId: cr.id, kind: "existing_account" as const };
    }
    const [openInvite] = await tx
      .select({ id: invitations.id })
      .from(invitations)
      .where(and(eq(invitations.orgId, org.id), eq(invitations.email, input.email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())));
    if (openInvite) throw new DomainError("DUPLICATE", "There is already an open invitation for this email. Withdraw it under Admin > Invitations first.");
    const cr = await createChangeRequestTx(tx, ctx, {
      type: "invitation.privileged",
      orgId: org.id,
      summary: `Invite ${input.name} (${input.email}) to ${org.name} as ${label}`,
      payload: { orgId: org.id, email: input.email, name: input.name, roleKey: C_LEVEL_ROLE },
      reason,
    });
    return { status: "pending_approval" as const, changeRequestId: cr.id, kind: "invitation" as const };
  });
}
