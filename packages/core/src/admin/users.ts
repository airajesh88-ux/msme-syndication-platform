import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { C_LEVEL_ROLE, ROLES, type RoleKey } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import {
  authPasskey,
  authSession,
  authTwoFactor,
  authUser,
  invitations,
  memberships,
  organizations,
  type OrgType,
  type Tx,
} from "@msme/db";
import { z } from "zod";
import { getEmail } from "../adapters";
import { createChangeRequestTx, registerChangeType } from "../change-requests";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";

export const INVITE_TTL_MS = 72 * 60 * 60 * 1000;

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

const inviteSchema = z.object({
  orgId: z.string().uuid(),
  email: z.string().email().max(254).transform((e) => e.trim().toLowerCase()),
  name: z.string().trim().min(2).max(120),
  roleKey: z.string(),
  reason: z.string().trim().max(500).optional(),
});

async function orgById(tx: Tx, orgId: string) {
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
  if (!org) throw new DomainError("NOT_FOUND", "Organisation not found");
  return org;
}

function assertRoleFitsOrg(roleKey: string, orgType: OrgType): RoleKey {
  const role = ROLES[roleKey as RoleKey];
  if (!role) throw new DomainError("BAD_ROLE", "Unknown role");
  if (role.orgType !== orgType) throw new DomainError("BAD_ROLE", `${role.name} is not a role for a ${orgType} organisation`);
  if (roleKey === "super_admin") throw new DomainError("BAD_ROLE", "The break-glass role cannot be assigned through the console");
  if (roleKey === C_LEVEL_ROLE) throw new DomainError("BAD_ROLE", "Propose C-level accounts under Staff > C-level accounts, where only a C-level executive (or, for the first one, a platform admin) can do it");
  return roleKey as RoleKey;
}

/** Inviters: platform staff with user.invite, or external admins with org.users.manage in their own org. */
function invitePermission(ctx: RequestContext) {
  return ctx.principal.activeOrgType === "platform" ? ("user.invite" as const) : ("org.users.manage" as const);
}

async function createInvitationTx(tx: Tx, ctx: RequestContext, input: { orgId: string; email: string; name: string; roleKey: string }, changeRequestId?: string) {
  const token = randomBytes(32).toString("base64url");
  const [inv] = await tx
    .insert(invitations)
    .values({
      orgId: input.orgId,
      email: input.email,
      name: input.name,
      roleKey: input.roleKey,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      changeRequestId: changeRequestId ?? null,
      createdBy: ctx.principal.userId,
      updatedBy: ctx.principal.userId,
    })
    .returning();
  await writeAudit(tx, actorOf(ctx), { action: "invitation.created", entityType: "invitation", entityId: inv!.id, after: { ...inv, tokenHash: undefined } });
  return { invitation: inv!, token };
}

async function sendInvitationEmail(email: string, name: string, orgName: string, token: string) {
  const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  await getEmail().send({
    to: email,
    subject: `You're invited to ${orgName} on the MSME syndication platform`,
    text: `Hello ${name},\n\nYou have been invited to join ${orgName} on the MSME syndication platform. Open this link to set up your account; it takes about two minutes. You will choose a password and then a passkey or an authenticator app.\n\n${base}/invite/${token}\n\nThe link works once and expires in 72 hours. If it expires, ask the person who invited you to send it again. If you were not expecting this, ignore this email.`,
  });
}

export async function inviteUser(ctx: RequestContext, raw: z.input<typeof inviteSchema>) {
  const input = inviteSchema.parse(raw);
  const result = await act(
    ctx,
    invitePermission(ctx),
    { orgId: input.orgId },
    async (tx) => {
      const org = await orgById(tx, input.orgId);
      const roleKey = assertRoleFitsOrg(input.roleKey, org.type);
      // Relationship managers may invite borrower users only.
      const isAdmin = ctx.principal.memberships.some((m) => m.orgId === ctx.principal.activeOrgId && m.roleKey === "platform_admin");
      if (ctx.principal.activeOrgType === "platform" && !isAdmin && org.type !== "borrower") {
        throw new DomainError("FORBIDDEN", "You can invite borrower users only");
      }
      const existing = await tx
        .select({ id: invitations.id })
        .from(invitations)
        .where(and(eq(invitations.orgId, org.id), eq(invitations.email, input.email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), sql`${invitations.expiresAt} > now()`));
      if (existing.length) throw new DomainError("DUPLICATE", "There is already an open invitation for this email");
      if (ROLES[roleKey].privileged) {
        const cr = await createChangeRequestTx(tx, ctx, {
          type: "invitation.privileged",
          orgId: org.id,
          summary: `Invite ${input.email} to ${org.name} as ${ROLES[roleKey].name}`,
          payload: { orgId: org.id, email: input.email, name: input.name, roleKey },
          reason: input.reason ?? "Privileged role invitation",
        });
        return { status: "pending_approval" as const, changeRequestId: cr.id };
      }
      const { invitation, token } = await createInvitationTx(tx, ctx, { ...input, roleKey });
      return { status: "invited" as const, invitationId: invitation.id, token, orgName: org.name };
    },
  );
  if (result.status === "invited") await sendInvitationEmail(input.email, input.name, result.orgName, result.token);
  return result.status === "invited" ? { status: result.status, invitationId: result.invitationId } : result;
}

const pendingInviteEmails = new WeakMap<object, { email: string; name: string; orgName: string; token: string }>();

registerChangeType("invitation.privileged", {
  maker: "user.invite",
  apply: async (tx, payload: { orgId: string; email: string; name: string; roleKey: string }, cr, ctx) => {
    const org = await orgById(tx, payload.orgId);
    const { invitation, token } = await createInvitationTx(tx, ctx, payload, cr.id);
    // Email after commit (see approveAndNotify); keep the token only in memory.
    pendingInviteEmails.set(cr, { email: payload.email, name: payload.name, orgName: org.name, token });
    await sendInvitationEmail(payload.email, payload.name, org.name, token);
    return { invitationId: invitation.id };
  },
});

export async function revokeInvitation(ctx: RequestContext, invitationId: string) {
  return act(
    ctx,
    invitePermission(ctx),
    async (tx) => {
      const [inv] = await tx.select().from(invitations).where(eq(invitations.id, invitationId));
      if (!inv) throw new DomainError("NOT_FOUND", "Invitation not found");
      return { orgId: inv.orgId };
    },
    async (tx) => {
      const [inv] = await tx.update(invitations).set({ revokedAt: new Date(), updatedBy: ctx.principal.userId, updatedAt: new Date() }).where(and(eq(invitations.id, invitationId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt))).returning();
      if (!inv) throw new DomainError("NOT_PENDING", "Invitation already used or revoked");
      await writeAudit(tx, actorOf(ctx), { action: "invitation.revoked", entityType: "invitation", entityId: invitationId });
      return inv;
    },
  );
}

/**
 * Sends an invitation again with a fresh link (the old link stops working). For an invitation
 * that expired or went astray, so nobody has to re-enter it or go through approval again.
 */
export async function resendInvitation(ctx: RequestContext, invitationId: string) {
  const out = await act(
    ctx,
    invitePermission(ctx),
    async (tx) => {
      const [inv] = await tx.select().from(invitations).where(eq(invitations.id, invitationId));
      if (!inv) throw new DomainError("NOT_FOUND", "Invitation not found");
      return { orgId: inv.orgId };
    },
    async (tx) => {
      const [inv] = await tx.select().from(invitations).where(eq(invitations.id, invitationId)).for("update");
      if (!inv) throw new DomainError("NOT_FOUND", "Invitation not found");
      if (inv.acceptedAt) throw new DomainError("NOT_PENDING", "This invitation has already been accepted");
      if (inv.revokedAt) throw new DomainError("NOT_PENDING", "This invitation was withdrawn; send a new one instead");
      const org = await orgById(tx, inv.orgId);
      await tx.update(invitations).set({ revokedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(invitations.id, inv.id));
      await writeAudit(tx, actorOf(ctx), { action: "invitation.revoked", entityType: "invitation", entityId: inv.id, after: { reason: "sent again with a new link" } });
      // The role was already approved (if privileged) for this person and organisation, so the fresh link keeps it.
      const { invitation, token } = await createInvitationTx(tx, ctx, { orgId: inv.orgId, email: inv.email, name: inv.name, roleKey: inv.roleKey }, inv.changeRequestId ?? undefined);
      return { invitation, token, orgName: org.name };
    },
  );
  await sendInvitationEmail(out.invitation.email, out.invitation.name, out.orgName, out.token);
  return { invitationId: out.invitation.id };
}

const assignSchema = z.object({
  userId: z.string().uuid(),
  orgId: z.string().uuid(),
  roleKey: z.string(),
  approvalLimitPaise: z.coerce.bigint().nonnegative().optional().nullable(),
  /** Last day of access (YYYY-MM-DD). Required for an inspector, at most 90 days ahead. */
  expiresOn: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional().nullable(),
  reason: z.string().trim().min(5).max(500),
});

/** Roles that only exist for a fixed period. */
const TIME_LIMITED_ROLES = new Set<string>(["inspector"]);
const MAX_TIME_LIMIT_DAYS = 90;

function expiryFor(roleKey: string, expiresOn?: string | null): string | null {
  if (!expiresOn) {
    if (TIME_LIMITED_ROLES.has(roleKey)) throw new DomainError("EXPIRY_REQUIRED", "Give the last day of access; this role is only for a fixed period");
    return null;
  }
  const end = new Date(`${expiresOn}T23:59:59+05:30`);
  const days = (end.getTime() - Date.now()) / 86_400_000;
  if (!(days > 0)) throw new DomainError("BAD_DATE", "The last day of access must be in the future");
  if (days > MAX_TIME_LIMIT_DAYS + 1) throw new DomainError("BAD_DATE", `Access can be given for at most ${MAX_TIME_LIMIT_DAYS} days at a time`);
  return end.toISOString();
}

async function insertMembership(tx: Tx, ctx: RequestContext, p: { userId: string; orgId: string; roleKey: string; approvalLimitPaise?: string | null; expiresAt?: string | null }, changeRequestId?: string) {
  const [dup] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, p.userId), eq(memberships.orgId, p.orgId), eq(memberships.roleKey, p.roleKey), eq(memberships.status, "active")));
  if (dup) throw new DomainError("DUPLICATE", "The user already has this role in this organisation");
  const [m] = await tx
    .insert(memberships)
    .values({
      userId: p.userId,
      orgId: p.orgId,
      roleKey: p.roleKey,
      approvalLimitPaise: p.approvalLimitPaise != null ? BigInt(p.approvalLimitPaise) : null,
      expiresAt: p.expiresAt ? new Date(p.expiresAt) : null,
      changeRequestId: changeRequestId ?? null,
      createdBy: ctx.principal.userId,
      updatedBy: ctx.principal.userId,
    })
    .returning();
  await writeAudit(tx, actorOf(ctx), { action: "membership.assigned", entityType: "membership", entityId: m!.id, after: m });
  return m!;
}

/** Assigns a role. Privileged roles become a change request for a different checker (SPEC 5.6). */
export async function assignRole(ctx: RequestContext, raw: z.input<typeof assignSchema>) {
  const input = assignSchema.parse(raw);
  return act(ctx, "user.role.assign", { targetUserId: input.userId }, async (tx) => {
    const org = await orgById(tx, input.orgId);
    const roleKey = assertRoleFitsOrg(input.roleKey, org.type);
    const payload = { userId: input.userId, orgId: org.id, roleKey, approvalLimitPaise: input.approvalLimitPaise?.toString() ?? null, expiresAt: expiryFor(roleKey, input.expiresOn) };
    if (ROLES[roleKey].privileged) {
      const cr = await createChangeRequestTx(tx, ctx, {
        type: "membership.assign",
        orgId: org.id,
        summary: `Give ${ROLES[roleKey].name} in ${org.name}`,
        payload,
        reason: input.reason,
        targetUserId: input.userId,
      });
      return { status: "pending_approval" as const, changeRequestId: cr.id };
    }
    const m = await insertMembership(tx, ctx, payload);
    return { status: "assigned" as const, membershipId: m.id };
  });
}

registerChangeType("membership.assign", {
  maker: "user.role.assign",
  apply: async (tx, p, cr, ctx) => {
    if (p.userId === ctx.principal.userId) throw new DomainError("SOD", "You cannot approve a change to your own access");
    const m = await insertMembership(tx, ctx, p, cr.id);
    return { membershipId: m.id };
  },
});

registerChangeType("membership.revoke", {
  maker: "user.role.assign",
  apply: async (tx, p: { membershipId: string }, _cr, ctx) => doRevoke(tx, ctx, p.membershipId, "approved change request"),
});

async function doRevoke(tx: Tx, ctx: RequestContext, membershipId: string, reason: string) {
  const [before] = await tx.select().from(memberships).where(eq(memberships.id, membershipId));
  if (!before || before.status !== "active") throw new DomainError("NOT_FOUND", "Active membership not found");
  const [after] = await tx
    .update(memberships)
    .set({ status: "revoked", updatedBy: ctx.principal.userId, updatedAt: new Date(), version: before.version + 1 })
    .where(eq(memberships.id, membershipId))
    .returning();
  await writeAudit(tx, actorOf(ctx), { action: "membership.revoked", entityType: "membership", entityId: membershipId, before, after: { ...after, reason } });
  return { membershipId };
}

/** Removing access reduces risk, so it applies at once (audited); a user cannot remove their own role. */
export async function revokeRole(ctx: RequestContext, membershipId: string, reason: string) {
  if (reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Give a reason");
  return act(
    ctx,
    "user.role.assign",
    async (tx) => {
      const [m] = await tx.select().from(memberships).where(eq(memberships.id, membershipId));
      if (!m) throw new DomainError("NOT_FOUND", "Membership not found");
      return { targetUserId: m.userId, orgId: m.orgId };
    },
    (tx) => doRevoke(tx, ctx, membershipId, reason),
  );
}

export async function setUserStatus(ctx: RequestContext, userId: string, status: "active" | "deactivated", reason: string) {
  if (reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Give a reason");
  return act(ctx, "user.deactivate", { targetUserId: userId }, async (tx) => {
    const [before] = await tx.select({ id: authUser.id, status: authUser.status }).from(authUser).where(eq(authUser.id, userId));
    if (!before) throw new DomainError("NOT_FOUND", "User not found");
    await tx.update(authUser).set({ status, updatedAt: new Date() }).where(eq(authUser.id, userId));
    if (status === "deactivated") await tx.delete(authSession).where(eq(authSession.userId, userId));
    await writeAudit(tx, actorOf(ctx), { action: `user.${status === "active" ? "reactivated" : "deactivated"}`, entityType: "user", entityId: userId, before, after: { status, reason } });
  });
}

export async function forceSignOut(ctx: RequestContext, userId: string) {
  return act(ctx, "user.force_signout", {}, async (tx) => {
    const removed = await tx.delete(authSession).where(eq(authSession.userId, userId)).returning({ id: authSession.id });
    await writeAudit(tx, actorOf(ctx), { action: "user.force_signout", entityType: "user", entityId: userId, after: { sessions: removed.length } });
    return removed.length;
  });
}

/** Resets the second factor. Needs step-up and a recorded identity check (SPEC 5.6). */
export async function resetMfa(ctx: RequestContext, userId: string, identityCheck: string) {
  if (identityCheck.trim().length < 10) throw new DomainError("IDENTITY_CHECK_REQUIRED", "Record how you confirmed the user's identity");
  return act(ctx, "user.mfa.reset", { targetUserId: userId }, async (tx) => {
    await tx.delete(authTwoFactor).where(eq(authTwoFactor.userId, userId));
    await tx.delete(authPasskey).where(eq(authPasskey.userId, userId));
    await tx.update(authUser).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(authUser.id, userId));
    await tx.delete(authSession).where(eq(authSession.userId, userId));
    await writeAudit(tx, actorOf(ctx), { action: "user.mfa_reset", entityType: "user", entityId: userId, after: { identityCheck } });
  });
}

export async function listUsers(ctx: RequestContext, q?: string) {
  return act(ctx, "user.view", {}, async (tx) => {
    const users = await tx
      .select({ id: authUser.id, name: authUser.name, email: authUser.email, status: authUser.status, twoFactorEnabled: authUser.twoFactorEnabled, lockedUntil: authUser.lockedUntil, createdAt: authUser.createdAt })
      .from(authUser)
      .where(q ? or(ilike(authUser.email, `%${q}%`), ilike(authUser.name, `%${q}%`)) : undefined)
      .orderBy(asc(authUser.email))
      .limit(200);
    const ids = users.map((u) => u.id);
    const ms = ids.length
      ? await tx
          .select({ id: memberships.id, userId: memberships.userId, roleKey: memberships.roleKey, orgId: memberships.orgId, orgName: organizations.name, orgType: organizations.type, limit: memberships.approvalLimitPaise })
          .from(memberships)
          .innerJoin(organizations, eq(organizations.id, memberships.orgId))
          .where(and(inArray(memberships.userId, ids), eq(memberships.status, "active")))
      : [];
    const passkeys = ids.length ? await tx.select({ userId: authPasskey.userId }).from(authPasskey).where(inArray(authPasskey.userId, ids)) : [];
    const pk = new Set(passkeys.map((p) => p.userId));
    return users.map((u) => ({ ...u, hasPasskey: pk.has(u.id), memberships: ms.filter((m) => m.userId === u.id) }));
  });
}

export async function getUserDetail(ctx: RequestContext, userId: string) {
  return act(ctx, "user.view", {}, async (tx) => {
    const [user] = await tx.select({ id: authUser.id, name: authUser.name, email: authUser.email, status: authUser.status, twoFactorEnabled: authUser.twoFactorEnabled, lockedUntil: authUser.lockedUntil, failedSignInCount: authUser.failedSignInCount, createdAt: authUser.createdAt }).from(authUser).where(eq(authUser.id, userId));
    if (!user) throw new DomainError("NOT_FOUND", "User not found");
    const ms = await tx
      .select({ id: memberships.id, roleKey: memberships.roleKey, orgId: memberships.orgId, orgName: organizations.name, orgType: organizations.type, status: memberships.status, limit: memberships.approvalLimitPaise, managerUserId: memberships.managerUserId, createdAt: memberships.createdAt })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(eq(memberships.userId, userId))
      .orderBy(desc(memberships.createdAt));
    const sessions = await tx.select({ id: authSession.id, createdAt: authSession.createdAt, updatedAt: authSession.updatedAt, ip: authSession.ipAddress, userAgent: authSession.userAgent, mfaVerifiedAt: authSession.mfaVerifiedAt }).from(authSession).where(eq(authSession.userId, userId));
    return { user, memberships: ms, sessions };
  });
}

export async function listInvitations(ctx: RequestContext) {
  return act(ctx, invitePermission(ctx), {}, (tx) =>
    tx
      .select({ id: invitations.id, email: invitations.email, name: invitations.name, roleKey: invitations.roleKey, orgName: organizations.name, expiresAt: invitations.expiresAt, acceptedAt: invitations.acceptedAt, revokedAt: invitations.revokedAt, createdAt: invitations.createdAt })
      .from(invitations)
      .innerJoin(organizations, eq(organizations.id, invitations.orgId))
      .orderBy(desc(invitations.createdAt))
      .limit(200),
  );
}

/**
 * Organisations the current user may invite into, with the roles that fit each:
 * platform admins any organisation, other staff (relationship managers) borrower
 * organisations, and lender or borrower admins only their own organisation.
 */
export async function listInviteTargets(ctx: RequestContext) {
  const isPlatformAdmin = ctx.principal.memberships.some((m) => m.orgId === ctx.principal.activeOrgId && m.roleKey === "platform_admin");
  const orgs = await act(ctx, invitePermission(ctx), {}, (tx) => {
    const active = eq(organizations.status, "active");
    const scope =
      ctx.principal.activeOrgType !== "platform"
        ? and(active, eq(organizations.id, ctx.principal.activeOrgId))
        : isPlatformAdmin
          ? active
          : and(active, eq(organizations.type, "borrower"));
    return tx.select({ id: organizations.id, name: organizations.name, type: organizations.type }).from(organizations).where(scope).orderBy(asc(organizations.name));
  });
  const types = new Set(orgs.map((o) => o.type));
  const roles = (Object.entries(ROLES) as [RoleKey, (typeof ROLES)[RoleKey]][])
    .filter(([k, r]) => k !== "super_admin" && k !== C_LEVEL_ROLE && types.has(r.orgType))
    .map(([key, r]) => ({ key, name: r.name, orgType: r.orgType, privileged: r.privileged }));
  return { orgs, roles };
}

const managerSchema = z.object({ userId: z.string().uuid(), orgId: z.string().uuid(), managerUserId: z.string().uuid().nullable() });

/** Names a person's manager in one organisation (role review COO-2). The manager must be active there; no loops. */
export async function setManager(ctx: RequestContext, raw: z.input<typeof managerSchema>) {
  const input = managerSchema.parse(raw);
  if (input.managerUserId === input.userId) throw new DomainError("INVALID", "A person cannot be their own manager");
  return act(ctx, "user.role.assign", { targetUserId: input.userId }, async (tx) => {
    const mine = await tx.select().from(memberships).where(and(eq(memberships.userId, input.userId), eq(memberships.orgId, input.orgId), eq(memberships.status, "active")));
    if (!mine.length) throw new DomainError("NOT_FOUND", "This person has no active role in that organisation");
    if (input.managerUserId) {
      const theirs = await tx.select().from(memberships).where(and(eq(memberships.userId, input.managerUserId), eq(memberships.orgId, input.orgId), eq(memberships.status, "active")));
      if (!theirs.length) throw new DomainError("WRONG_ORG", "The manager must have an active role in the same organisation");
      if (theirs.some((m) => m.managerUserId === input.userId)) throw new DomainError("INVALID", "That would make each the other's manager");
    }
    await tx.update(memberships).set({ managerUserId: input.managerUserId, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(and(eq(memberships.userId, input.userId), eq(memberships.orgId, input.orgId), eq(memberships.status, "active")));
    await writeAudit(tx, actorOf(ctx), { action: "membership.manager_set", entityType: "user", entityId: input.userId, before: { managerUserId: mine[0]!.managerUserId }, after: { orgId: input.orgId, managerUserId: input.managerUserId } });
    return { ok: true };
  });
}

/** Active people in one organisation, for picking a manager. */
export async function orgPeople(ctx: RequestContext, orgId: string) {
  return read(ctx, "user.view", (tx) =>
    tx.selectDistinct({ id: authUser.id, name: authUser.name, email: authUser.email }).from(memberships).innerJoin(authUser, eq(authUser.id, memberships.userId)).where(and(eq(memberships.orgId, orgId), eq(memberships.status, "active"), eq(authUser.status, "active"))).orderBy(authUser.name),
  );
}
