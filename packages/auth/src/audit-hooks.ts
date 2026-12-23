import { eq, sql } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { authSession, authUser, SYSTEM_CONTEXT, withTenant } from "@msme/db";

export const LOCKOUT_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

export interface AuthEventMeta {
  ip?: string | null;
  userAgent?: string | null;
}

export async function authAudit(action: string, userId: string | null, meta: AuthEventMeta, after?: unknown) {
  await withTenant(SYSTEM_CONTEXT, (tx) =>
    writeAudit(tx, { userId, orgId: null, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null }, { action, entityType: "user", entityId: userId, after }),
  );
}

export async function findUserByEmail(email: string) {
  const [u] = await withTenant(SYSTEM_CONTEXT, (tx) =>
    tx.select({ id: authUser.id, status: authUser.status, lockedUntil: authUser.lockedUntil, failed: authUser.failedSignInCount }).from(authUser).where(eq(authUser.email, email.trim().toLowerCase())),
  );
  return u ?? null;
}

export async function findUserById(id: string) {
  const [u] = await withTenant(SYSTEM_CONTEXT, (tx) =>
    tx.select({ id: authUser.id, status: authUser.status, lockedUntil: authUser.lockedUntil, failed: authUser.failedSignInCount }).from(authUser).where(eq(authUser.id, id)),
  );
  return u ?? null;
}

/** Counts a failed attempt; the fifth locks the account for 15 minutes and signs it out everywhere. */
export async function recordFailure(userId: string, meta: AuthEventMeta, kind: "password" | "totp" | "otp") {
  const locked = await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [u] = await tx
      .update(authUser)
      .set({ failedSignInCount: sql`${authUser.failedSignInCount} + 1` })
      .where(eq(authUser.id, userId))
      .returning({ failed: authUser.failedSignInCount });
    if (u && u.failed >= LOCKOUT_ATTEMPTS) {
      await tx.update(authUser).set({ lockedUntil: new Date(Date.now() + LOCKOUT_MINUTES * 60_000), failedSignInCount: 0 }).where(eq(authUser.id, userId));
      await tx.delete(authSession).where(eq(authSession.userId, userId));
      return true;
    }
    return false;
  });
  await authAudit(kind === "password" ? "auth.sign_in.failed" : "auth.step_up.failed", userId, meta, { kind });
  if (locked) {
    await authAudit("auth.locked", userId, meta, { minutes: LOCKOUT_MINUTES });
    await authAudit("security.alert.account_locked", userId, meta, { reason: `${LOCKOUT_ATTEMPTS} failed attempts` });
  }
  return locked;
}

export async function resetFailures(userId: string) {
  await withTenant(SYSTEM_CONTEXT, (tx) => tx.update(authUser).set({ failedSignInCount: 0 }).where(eq(authUser.id, userId)));
}

export function isLocked(u: { lockedUntil: Date | null } | null) {
  return Boolean(u?.lockedUntil && u.lockedUntil.getTime() > Date.now());
}
