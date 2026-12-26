import { MFA_POLICY, type Principal, type RoleKey } from "@msme/authz";
import type { OrgType } from "@msme/db";

/** Strictest session rules across the user's organisations (SPEC 5.2). */
export function sessionPolicy(principal: Pick<Principal, "memberships">) {
  let idle = Infinity;
  let absolute = Infinity;
  let mfaRequired = false;
  for (const m of principal.memberships) {
    const p = MFA_POLICY[m.orgType as OrgType];
    idle = Math.min(idle, p.idleMinutes);
    absolute = Math.min(absolute, p.absoluteHours);
    if (p.required === true || (p.required === "admin_only" && (m.roleKey as RoleKey) === "borrower_admin")) mfaRequired = true;
  }
  if (principal.memberships.length === 0) {
    // Fail closed: with no membership there is nothing to relax the rules, so apply the strictest ones.
    const all = Object.values(MFA_POLICY);
    idle = Math.min(...all.map((p) => p.idleMinutes));
    absolute = Math.min(...all.map((p) => p.absoluteHours));
    mfaRequired = true;
  }
  return { idleMinutes: idle, absoluteHours: absolute, mfaRequired };
}

export type SessionVerdict = "ok" | "idle" | "expired" | "mfa_enrol" | "mfa_verify";

export function checkSessionRules(
  session: { createdAt: Date; updatedAt: Date; mfaVerifiedAt: Date | null },
  principal: Pick<Principal, "memberships">,
  mfaEnrolled: boolean,
  now = Date.now(),
): SessionVerdict {
  const policy = sessionPolicy(principal);
  if (now - session.updatedAt.getTime() > policy.idleMinutes * 60_000) return "idle";
  if (now - session.createdAt.getTime() > policy.absoluteHours * 3_600_000) return "expired";
  if (policy.mfaRequired && !mfaEnrolled) return "mfa_enrol";
  if (policy.mfaRequired && !session.mfaVerifiedAt) return "mfa_verify";
  return "ok";
}
