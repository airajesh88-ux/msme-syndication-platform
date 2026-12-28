import { eq } from "drizzle-orm";
import { authSession, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { getAuth } from "./auth";
import { authAudit } from "./audit-hooks";
import { clientIp } from "@msme/config";

/**
 * Step-up authentication (SPEC 5.2): verifies a fresh TOTP code for the signed-in session
 * and records the time on the session, which the policy engine reads (10-minute window).
 * Failed codes count toward the account lockout (see the after hook in auth.ts).
 */
export async function stepUpWithTotp(headers: Headers, code: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const auth = getAuth();
  const session = await auth.api.getSession({ headers });
  if (!session) return { ok: false, message: "You are signed out" };
  try {
    await auth.api.verifyTOTP({ headers, body: { code } });
  } catch (err) {
    // The failure is already counted toward the lockout by the after hook in auth.ts
    // (verify-totp runs through it); counting it here too locked people out after 3 codes.
    return { ok: false, message: err instanceof Error ? err.message : "That code is not right" };
  }
  await withTenant(SYSTEM_CONTEXT, (tx) => tx.update(authSession).set({ mfaVerifiedAt: new Date() }).where(eq(authSession.id, session.session.id)));
  await authAudit("auth.step_up", session.user.id, { ip: clientIp(headers), userAgent: headers.get("user-agent") });
  return { ok: true };
}
