import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { and, eq } from "drizzle-orm";
import type { Principal } from "@msme/authz";
import { authAudit, checkSessionRules, getAuth } from "@msme/auth";
import { loadPrincipal, listUserOrgs, mySignupStatus, termsStatus, type PlatformTerms, type RequestContext, type UserOrg } from "@msme/core";
import { authPasskey, authSession, SYSTEM_CONTEXT, withTenant, type OrgType } from "@msme/db";

export const ACTIVE_ORG_COOKIE = "msme_org";
const SESSION_EXTEND_SECONDS = 30 * 60;

export type SessionState =
  | { kind: "anonymous"; reason?: "idle" | "expired" | "inactive" }
  | { kind: "no_membership"; user: SessionUser }
  | { kind: "applicant"; user: SessionUser }
  | { kind: "mfa_enrol"; user: SessionUser; principal: Principal }
  | { kind: "mfa_verify"; user: SessionUser; principal: Principal }
  | { kind: "terms"; user: SessionUser; principal: Principal; terms: PlatformTerms; acceptedVersion: string | null }
  | { kind: "ok"; user: SessionUser; principal: Principal; ctx: RequestContext; orgs: UserOrg[]; sessionId: string };

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  twoFactorEnabled: boolean;
  hasPasskey: boolean;
}

export async function requestMeta() {
  const h = await headers();
  return {
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? null,
    userAgent: h.get("user-agent"),
    requestId: h.get("x-request-id"),
  };
}

/**
 * The session guard, run for every signed-in page and action: idle and absolute timeouts,
 * deactivated accounts, second-factor enrolment and verification, then the principal.
 */
export const getSessionState = cache(async (): Promise<SessionState> => {
  const h = await headers();
  const auth = getAuth();
  const s = await auth.api.getSession({ headers: h, query: { disableRefresh: true } });
  if (!s) return { kind: "anonymous" };
  const session = s.session as typeof s.session & { mfaVerifiedAt?: Date | null };
  const rawUser = s.user as typeof s.user & { status?: string; twoFactorEnabled?: boolean | null };
  const meta = await requestMeta();

  const revoke = async (reason: "idle" | "expired" | "inactive") => {
    await withTenant(SYSTEM_CONTEXT, (tx) => tx.delete(authSession).where(eq(authSession.id, session.id)));
    await authAudit(`auth.session.${reason}`, rawUser.id, meta);
    return { kind: "anonymous", reason } as const;
  };
  if (rawUser.status && rawUser.status !== "active") return revoke("inactive");

  const jar = await cookies();
  // Independent lookups run side by side, so a page pays one database round trip for them, not three.
  const [principal, passkeys, orgList, terms] = await Promise.all([
    loadPrincipal({
      userId: rawUser.id,
      activeOrgId: jar.get(ACTIVE_ORG_COOKIE)?.value ?? null,
      mfaVerifiedAt: session.mfaVerifiedAt ? new Date(session.mfaVerifiedAt) : null,
    }),
    withTenant(SYSTEM_CONTEXT, (tx) => tx.select({ id: authPasskey.id }).from(authPasskey).where(eq(authPasskey.userId, rawUser.id)).limit(1)),
    listUserOrgs(rawUser.id),
    termsStatus(rawUser.id),
  ]);
  const user: SessionUser = { id: rawUser.id, name: rawUser.name, email: rawUser.email, twoFactorEnabled: Boolean(rawUser.twoFactorEnabled), hasPasskey: passkeys.length > 0 };
  if (!principal) {
    // Someone who signed up themselves and is not approved yet works on their profile at /welcome.
    const signup = await mySignupStatus(rawUser.id);
    if (!signup || signup === "approved") return { kind: "no_membership", user };
    // Applicants get the same rolling 30-minute idle window as other external users.
    if (Date.now() - new Date(session.updatedAt).getTime() > 30_000) {
      await withTenant(SYSTEM_CONTEXT, (tx) =>
        tx.update(authSession).set({ updatedAt: new Date(), expiresAt: new Date(Date.now() + SESSION_EXTEND_SECONDS * 1000) }).where(eq(authSession.id, session.id)),
      );
    }
    return { kind: "applicant", user };
  }

  const now = Date.now();
  const lastActive = new Date(session.updatedAt).getTime();
  const verdict = checkSessionRules(
    { createdAt: new Date(session.createdAt), updatedAt: new Date(session.updatedAt), mfaVerifiedAt: session.mfaVerifiedAt ? new Date(session.mfaVerifiedAt) : null },
    principal,
    user.twoFactorEnabled || user.hasPasskey,
    now,
  );
  if (verdict === "idle" || verdict === "expired") return revoke(verdict);

  // Rolling refresh (the auth library's own refresh is off so idle time is measured exactly).
  if (now - lastActive > 30_000) {
    await withTenant(SYSTEM_CONTEXT, (tx) =>
      tx.update(authSession).set({ updatedAt: new Date(now), expiresAt: new Date(now + SESSION_EXTEND_SECONDS * 1000) }).where(and(eq(authSession.id, session.id))),
    );
  }
  if (verdict === "mfa_enrol") return { kind: "mfa_enrol", user, principal };
  if (verdict === "mfa_verify") return { kind: "mfa_verify", user, principal };
  // The platform terms and privacy notice come after the second factor, once we know who this is (LEG-6).
  if (terms.due) return { kind: "terms", user, principal, terms: terms.current, acceptedVersion: terms.acceptedVersion };

  return { kind: "ok", user, principal, ctx: { principal, meta }, orgs: orgList, sessionId: session.id };
});

/** For pages: returns the context or redirects to the right sign-in step. */
export async function requireSession(): Promise<Extract<SessionState, { kind: "ok" }>> {
  const s = await getSessionState();
  switch (s.kind) {
    case "anonymous":
      redirect(s.reason ? `/sign-in?reason=${s.reason}` : "/sign-in");
    case "no_membership":
      redirect("/no-access");
    case "applicant":
      redirect("/welcome");
    case "mfa_enrol":
      redirect("/security/setup");
    case "mfa_verify":
      redirect("/sign-in/verify");
    case "terms":
      redirect("/terms");
    default:
      return s;
  }
}

export function homeFor(orgType: OrgType): string {
  return { platform: "/staff", lender: "/lender", borrower: "/borrower", partner: "/partner", agency: "/agency" }[orgType];
}
