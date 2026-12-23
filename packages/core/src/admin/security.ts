import { and, desc, eq, gt, inArray, isNull, like, sql } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { auditEvents, authSession, authUser, breakGlassEvents, ipAllowlist, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { z } from "zod";
import { act, actorOf, DomainError, type RequestContext } from "../context";

export async function securityOverview(ctx: RequestContext) {
  return act(ctx, "security.view", {}, async (tx) => {
    const sessions = await tx
      .select({ id: authSession.id, userId: authSession.userId, email: authUser.email, createdAt: authSession.createdAt, updatedAt: authSession.updatedAt, ip: authSession.ipAddress, userAgent: authSession.userAgent, mfaVerifiedAt: authSession.mfaVerifiedAt, expiresAt: authSession.expiresAt })
      .from(authSession)
      .innerJoin(authUser, eq(authUser.id, authSession.userId))
      .where(gt(authSession.expiresAt, new Date()))
      .orderBy(desc(authSession.updatedAt))
      .limit(200);
    const failed = await tx
      .select()
      .from(auditEvents)
      .where(inArray(auditEvents.action, ["auth.sign_in.failed", "auth.locked", "auth.step_up.failed"]))
      .orderBy(desc(auditEvents.seq))
      .limit(100);
    const locked = await tx.select({ id: authUser.id, email: authUser.email, lockedUntil: authUser.lockedUntil }).from(authUser).where(gt(authUser.lockedUntil, new Date()));
    const allowlist = await tx.select().from(ipAllowlist).where(isNull(ipAllowlist.deletedAt));
    const breakGlass = await tx.select().from(breakGlassEvents).orderBy(desc(breakGlassEvents.startedAt)).limit(50);
    const alerts = await tx
      .select()
      .from(auditEvents)
      .where(like(auditEvents.action, "security.alert%"))
      .orderBy(desc(auditEvents.seq))
      .limit(50);
    return { sessions, failed, locked, allowlist, breakGlass, alerts };
  });
}

export async function revokeSession(ctx: RequestContext, sessionId: string) {
  return act(
    ctx,
    "user.force_signout",
    async (tx) => {
      const [s] = await tx.select({ userId: authSession.userId }).from(authSession).where(eq(authSession.id, sessionId));
      if (!s) throw new DomainError("NOT_FOUND", "Session not found");
      return {};
    },
    async (tx) => {
      const [s] = await tx.delete(authSession).where(eq(authSession.id, sessionId)).returning({ userId: authSession.userId });
      await writeAudit(tx, actorOf(ctx), { action: "session.revoked", entityType: "session", entityId: sessionId, after: { userId: s?.userId } });
    },
  );
}

/** A user's own sessions (see and revoke, SPEC 5.2). */
export async function listOwnSessions(ctx: RequestContext) {
  return withTenant({ userId: ctx.principal.userId, orgId: ctx.principal.activeOrgId, platform: false }, (tx) =>
    tx.select({ id: authSession.id, createdAt: authSession.createdAt, updatedAt: authSession.updatedAt, ip: authSession.ipAddress, userAgent: authSession.userAgent }).from(authSession).where(eq(authSession.userId, ctx.principal.userId)).orderBy(desc(authSession.updatedAt)),
  );
}

export async function revokeOwnSession(ctx: RequestContext, sessionId: string) {
  return withTenant({ userId: ctx.principal.userId, orgId: ctx.principal.activeOrgId, platform: false }, async (tx) => {
    const del = await tx.delete(authSession).where(and(eq(authSession.id, sessionId), eq(authSession.userId, ctx.principal.userId))).returning({ id: authSession.id });
    if (!del.length) throw new DomainError("NOT_FOUND", "Session not found");
    await writeAudit(tx, actorOf(ctx), { action: "session.revoked_by_owner", entityType: "session", entityId: sessionId });
  });
}

const cidrRe = /^(\d{1,3}\.){3}\d{1,3}\/(\d|[12]\d|3[0-2])$|^[0-9a-f:]+\/\d{1,3}$/i;

export async function addAllowlistEntry(ctx: RequestContext, input: { cidr: string; note: string }) {
  const p = z.object({ cidr: z.string().regex(cidrRe, "Use CIDR notation, for example 203.0.113.0/24"), note: z.string().trim().min(3).max(200) }).parse(input);
  return act(ctx, "security.ip_allowlist.change", {}, async (tx) => {
    const [row] = await tx.insert(ipAllowlist).values({ ...p, createdBy: ctx.principal.userId, updatedBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "ip_allowlist.added", entityType: "ip_allowlist", entityId: row!.id, after: row });
    return row!;
  });
}

export async function removeAllowlistEntry(ctx: RequestContext, id: string) {
  return act(ctx, "security.ip_allowlist.change", {}, async (tx) => {
    const [row] = await tx.update(ipAllowlist).set({ deletedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(ipAllowlist.id, id)).returning();
    if (!row) throw new DomainError("NOT_FOUND", "Entry not found");
    await writeAudit(tx, actorOf(ctx), { action: "ip_allowlist.removed", entityType: "ip_allowlist", entityId: id, before: row });
  });
}

function ipToBigInt(ip: string): bigint | null {
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return m.slice(1).reduce((acc, o) => (acc << 8n) + BigInt(Number(o)), 0n);
}

export function ipInCidr(ip: string, cidr: string): boolean {
  const [net, bitsStr] = cidr.split("/");
  const a = ipToBigInt(ip.replace(/^::ffff:/, ""));
  const b = ipToBigInt(net ?? "");
  if (a == null || b == null) return false;
  const bits = BigInt(Number(bitsStr));
  const mask = bits === 0n ? 0n : ((1n << bits) - 1n) << (32n - bits);
  return (a & mask) === (b & mask);
}

/** True when the admin allowlist is empty (not configured) or the ip matches an entry. */
export async function adminIpAllowed(ip: string | null): Promise<boolean> {
  const rows = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select().from(ipAllowlist).where(isNull(ipAllowlist.deletedAt)));
  if (rows.length === 0) return true;
  if (!ip) return false;
  return rows.some((r) => ipInCidr(ip, r.cidr));
}

export const securityAlertActions = sql`'security.alert'`;
