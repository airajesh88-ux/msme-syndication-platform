import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { authUser, authVerification, invitations, memberships, organizations, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { hashToken, DomainError } from "@msme/core";
import { uuidv7 } from "uuidv7";
import { getAuth } from "./auth";
import { sendOrExplain, throttle } from "./signup";
import { isBreachedPassword, passwordProblems } from "./passwords";
import { clientIp } from "@msme/config";

export type InvitationState = "valid" | "expired" | "used" | "revoked" | "not_found";

export async function lookupInvitation(token: string) {
  const rows = await withTenant(SYSTEM_CONTEXT, (tx) =>
    tx
      .select({ inv: invitations, orgName: organizations.name, orgType: organizations.type, orgStatus: organizations.status })
      .from(invitations)
      .innerJoin(organizations, eq(organizations.id, invitations.orgId))
      .where(eq(invitations.tokenHash, hashToken(token))),
  );
  const row = rows[0];
  if (!row) return { state: "not_found" as InvitationState, invitation: null };
  const { inv } = row;
  const state: InvitationState = inv.revokedAt ? "revoked" : inv.acceptedAt ? "used" : inv.expiresAt.getTime() <= Date.now() ? "expired" : "valid";
  return {
    state,
    invitation: { id: inv.id, email: inv.email, name: inv.name, roleKey: inv.roleKey, orgId: inv.orgId, orgName: row.orgName, orgType: row.orgType, expiresAt: inv.expiresAt },
  };
}

const otpId = (invitationId: string) => `invite-otp:${invitationId}`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Borrowers prove control of their email with a one-time code before setting a password (SPEC 5.2). */
export async function sendInvitationCode(token: string) {
  const { state, invitation } = await lookupInvitation(token);
  if (state !== "valid" || !invitation) throw new DomainError("INVITE_INVALID", "This invitation link is not valid any more");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  // Each new code resets the attempt count, so new codes are limited too (5 an hour per invitation).
  const throttleIds = await throttle([{ key: `invite-code:${invitation.id}`, limit: 5 }]);
  await withTenant(SYSTEM_CONTEXT, async (tx) => {
    await tx.execute(sql`delete from auth_verification where identifier = ${otpId(invitation.id)}`);
    await tx.insert(authVerification).values({ id: uuidv7(), identifier: otpId(invitation.id), value: JSON.stringify({ h: sha(code), attempts: 0 }), expiresAt: new Date(Date.now() + 10 * 60_000) });
  });
  await sendOrExplain({ to: invitation.email, subject: "Your verification code", text: `Your code is ${code}. It expires in 10 minutes.` }, throttleIds);
}

async function checkInvitationCode(invitationId: string, code: string): Promise<boolean> {
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [row] = await tx.select().from(authVerification).where(and(eq(authVerification.identifier, otpId(invitationId)), gt(authVerification.expiresAt, new Date()))).for("update");
    if (!row) return false;
    const v = JSON.parse(row.value) as { h: string; attempts: number };
    if (v.attempts >= 3) return false;
    const ok = timingSafeEqual(Buffer.from(v.h), Buffer.from(sha(code.trim())));
    if (ok) await tx.delete(authVerification).where(eq(authVerification.id, row.id));
    else await tx.update(authVerification).set({ value: JSON.stringify({ ...v, attempts: v.attempts + 1 }) }).where(eq(authVerification.id, row.id));
    return ok;
  });
}

export interface AcceptInput {
  token: string;
  password: string;
  code?: string;
  headers: Headers;
}

/**
 * Accepts an invitation: single use, 72 hours, creates the account (invite-only sign-up),
 * the membership, and signs the user in. The user then enrols a second factor where required.
 */
export async function acceptInvitation(input: AcceptInput) {
  const { state, invitation } = await lookupInvitation(input.token);
  if (state !== "valid" || !invitation) throw new DomainError("INVITE_INVALID", "This invitation link is not valid any more");

  // Check the password and the account first, so a weak password does not use up the emailed code.
  const problems = passwordProblems(input.password, { email: invitation.email, name: invitation.name });
  if (problems.length) throw new DomainError("WEAK_PASSWORD", problems.join(". "));
  if (process.env.CHECK_BREACHED_PASSWORDS === "true" && (await isBreachedPassword(input.password))) {
    throw new DomainError("BREACHED_PASSWORD", "This password appears in known data breaches. Choose another.");
  }

  const auth = getAuth();
  const ctx = await auth.$context;
  const [existing] = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, invitation.email)));
  if (existing) {
    // Existing users join a new organisation from the signed-in console instead.
    throw new DomainError("ACCOUNT_EXISTS", "You already have an account. Sign in first, then open the invitation link again.");
  }

  if (invitation.orgType === "borrower") {
    if (!input.code || !(await checkInvitationCode(invitation.id, input.code))) {
      throw new DomainError("BAD_CODE", "That code is not right or has expired. Ask for a new code.");
    }
  }

  // Claim the invitation first so a second use fails even under concurrency.
  const claimed = await withTenant(SYSTEM_CONTEXT, (tx) =>
    tx
      .update(invitations)
      .set({ acceptedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(invitations.id, invitation.id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())))
      .returning({ id: invitations.id }),
  );
  if (!claimed.length) throw new DomainError("INVITE_INVALID", "This invitation link has already been used");

  const hash = await ctx.password.hash(input.password);
  const user = await ctx.internalAdapter.createUser({ email: invitation.email, name: invitation.name, emailVerified: true }, { method: "admin" });
  await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });

  await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [m] = await tx
      .insert(memberships)
      .values({ orgId: invitation.orgId, userId: user.id, roleKey: invitation.roleKey, createdBy: user.id, updatedBy: user.id })
      .returning();
    await writeAudit(tx, { userId: user.id, orgId: invitation.orgId, ip: clientIp(input.headers), userAgent: input.headers.get("user-agent") }, {
      action: "invitation.accepted",
      entityType: "invitation",
      entityId: invitation.id,
      after: { membershipId: m!.id, roleKey: invitation.roleKey },
    });
  });

  // Sign in with the new password (sets the session cookie through nextCookies()).
  await auth.api.signInEmail({ body: { email: invitation.email, password: input.password }, headers: input.headers });
  return { userId: user.id, orgType: invitation.orgType };
}
