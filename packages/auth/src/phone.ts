import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { authSession, authUser, authVerification, getDb, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { getEmail, getFieldCrypto, getSms, logger } from "@msme/core";
import { authAudit } from "./audit-hooks";
import { OTP_TEMPLATE_ID, phoneContext } from "./phone-context";
import { getAuth } from "./auth";
import { clientIp } from "@msme/config";

/**
 * Sign-in with a one-time code sent by SMS to a verified mobile number (role review BOR-1).
 *
 * The number is stored encrypted, with a keyed hash for lookups, like PAN; it is never logged.
 * Codes reuse the email-code machinery (same expiry, attempts, lockout and audit), routed to SMS:
 * while a phone request runs, the code goes to the phone instead of the inbox and the session is
 * marked "phone_otp". Replies never say whether a number is registered.
 *
 * Real sending needs a DLT-registered SMS provider and template (India). Until one is contracted,
 * the SMS adapter writes to the synthetic outbox.
 */

export class PhoneError extends Error {
  constructor(
    public code: "INVALID_PHONE" | "RATE_LIMITED" | "BAD_CODE" | "TAKEN" | "STEP_UP" | "SIGNED_OUT",
    message: string,
  ) {
    super(message);
  }
}

/** Indian mobile numbers only for now: 10 digits starting 6 to 9, with or without +91. */
export function normalisePhone(raw: string): string {
  const digits = raw.replace(/[\s\-()]/g, "");
  const m = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(digits);
  if (!m) throw new PhoneError("INVALID_PHONE", "Enter a 10-digit Indian mobile number");
  return `+91${m[1]}`;
}
const last4 = (phone: string) => phone.slice(-4);

/** Fixed-window counter in the auth rate-limit table, shared by every server instance. */
async function allow(key: string, windowSeconds: number, max: number): Promise<boolean> {
  const now = Date.now();
  const res = await getDb().execute(sql`
    insert into auth_rate_limit (id, key, count, last_request) values (${uuidv7()}, ${key}, 1, ${now})
    on conflict (key) do update set
      count = case when auth_rate_limit.last_request < ${now - windowSeconds * 1000} then 1 else auth_rate_limit.count + 1 end,
      last_request = case when auth_rate_limit.last_request < ${now - windowSeconds * 1000} then ${now} else auth_rate_limit.last_request end
    returning count`);
  return Number((res.rows[0] as { count: number }).count) <= max;
}

async function userByPhone(phone: string) {
  const hash = getFieldCrypto().lookupHash(phone);
  const [u] = await withTenant(SYSTEM_CONTEXT, (tx) =>
    tx.select({ id: authUser.id, email: authUser.email, status: authUser.status }).from(authUser).where(eq(authUser.phoneHash, hash)),
  );
  return u ?? null;
}

type Meta = { ip: string | null; userAgent: string | null };
const metaOf = (h: Headers): Meta => ({ ip: clientIp(h), userAgent: h.get("user-agent") });

/** Step 1 of sign-in: send a code if the number belongs to an active account. Always answers the same way. */
export async function sendPhoneSignInCode(rawPhone: string, headers: Headers): Promise<void> {
  const phone = normalisePhone(rawPhone);
  const m = metaOf(headers);
  const hash = getFieldCrypto().lookupHash(phone);
  if (!(await allow(`phone-send:${hash}`, 600, 3)) || !(await allow(`phone-send-ip:${m.ip ?? "unknown"}`, 600, 20))) {
    throw new PhoneError("RATE_LIMITED", "Too many codes asked for. Wait 10 minutes and try again.");
  }
  const u = await userByPhone(phone);
  if (!u || u.status !== "active") {
    await authAudit("auth.phone_code.unknown_number", null, m);
    return;
  }
  await phoneContext.run({ phone }, () => getAuth().api.sendVerificationOTP({ body: { email: u.email, type: "sign-in" }, headers }));
}

/** Step 2: check the code and sign in. Returns Better Auth's response, whose Set-Cookie starts the session. */
export async function verifyPhoneSignIn(rawPhone: string, otp: string, headers: Headers): Promise<Response> {
  const phone = normalisePhone(rawPhone);
  const m = metaOf(headers);
  if (!(await allow(`phone-verify-ip:${m.ip ?? "unknown"}`, 600, 30))) throw new PhoneError("RATE_LIMITED", "Too many attempts. Wait 10 minutes and try again.");
  const u = await userByPhone(phone);
  if (!u || u.status !== "active") throw new PhoneError("BAD_CODE", "That code is not right, or it has expired");
  const res = await phoneContext.run({ phone }, () =>
    getAuth().api.signInEmailOTP({ body: { email: u.email, otp: otp.trim() }, headers, asResponse: true }),
  );
  if (!res.ok) throw new PhoneError("BAD_CODE", "That code is not right, or it has expired");
  return res;
}

// --- Adding a mobile number to your own account -------------------------------------------------

const ENROL_TTL_MS = 5 * 60_000;
const codeHash = (userId: string, code: string) => createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "").update(`${userId}:${code}`).digest("hex");

async function signedInUser(headers: Headers) {
  const session = await getAuth().api.getSession({ headers });
  if (!session) throw new PhoneError("SIGNED_OUT", "You are signed out");
  const [row] = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select({ mfaVerifiedAt: authSession.mfaVerifiedAt }).from(authSession).where(eq(authSession.id, session.session.id)));
  return { user: session.user as { id: string; email: string; twoFactorEnabled?: boolean | null }, mfaVerifiedAt: row?.mfaVerifiedAt ?? null };
}

/** Sends a code to the new number. People with an authenticator app confirm it first (step-up, 10 minutes). */
export async function startPhoneEnrolment(headers: Headers, rawPhone: string): Promise<{ last4: string }> {
  const phone = normalisePhone(rawPhone);
  const { user, mfaVerifiedAt } = await signedInUser(headers);
  if (user.twoFactorEnabled && (!mfaVerifiedAt || Date.now() - mfaVerifiedAt.getTime() > 10 * 60_000)) {
    throw new PhoneError("STEP_UP", "Confirm with your authenticator app first, then add the number");
  }
  if (!(await allow(`phone-enrol:${user.id}`, 600, 3))) throw new PhoneError("RATE_LIMITED", "Too many codes asked for. Wait 10 minutes and try again.");
  const other = await userByPhone(phone);
  if (other && other.id !== user.id) throw new PhoneError("TAKEN", "This number is already used by another account");
  const crypto = getFieldCrypto();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const value = JSON.stringify({ codeHash: codeHash(user.id, code), phoneEnc: await crypto.encrypt(phone), phoneHash: crypto.lookupHash(phone), attempts: 0 });
  const db = getDb();
  await db.delete(authVerification).where(eq(authVerification.identifier, `phone-enrol:${user.id}`));
  await db.insert(authVerification).values({ id: uuidv7(), identifier: `phone-enrol:${user.id}`, value, expiresAt: new Date(Date.now() + ENROL_TTL_MS) });
  await getSms().sendSms({ to: phone, templateId: OTP_TEMPLATE_ID(), text: `${code} is your MSME Syndication code to add this number. It expires in 5 minutes. Do not share it.` });
  return { last4: last4(phone) };
}

/** Confirms the code; the number is saved for sign-in and the account's email is told. */
export async function confirmPhoneEnrolment(headers: Headers, code: string): Promise<{ last4: string }> {
  const { user } = await signedInUser(headers);
  // Checked under a row lock, so parallel guesses wait their turn and the 3-attempt limit holds.
  const checked = await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [v] = await tx.select().from(authVerification).where(eq(authVerification.identifier, `phone-enrol:${user.id}`)).for("update");
    if (!v || v.expiresAt.getTime() < Date.now()) return { ok: false as const, message: "That code has expired. Ask for a new one." };
    const pending = JSON.parse(v.value) as { codeHash: string; phoneEnc: string; phoneHash: string; attempts: number };
    const ok = timingSafeEqual(Buffer.from(pending.codeHash), Buffer.from(codeHash(user.id, code.trim())));
    if (!ok) {
      pending.attempts += 1;
      if (pending.attempts >= 3) await tx.delete(authVerification).where(eq(authVerification.id, v.id));
      else await tx.update(authVerification).set({ value: JSON.stringify(pending), updatedAt: new Date() }).where(eq(authVerification.id, v.id));
      return { ok: false as const, message: pending.attempts >= 3 ? "Too many wrong codes. Ask for a new one." : "That code is not right" };
    }
    await tx.delete(authVerification).where(eq(authVerification.id, v.id));
    return { ok: true as const, pending };
  });
  if (!checked.ok) throw new PhoneError("BAD_CODE", checked.message);
  const { pending } = checked;
  const phone = await getFieldCrypto().decrypt(pending.phoneEnc);
  const taken = await userByPhone(phone);
  if (taken && taken.id !== user.id) throw new PhoneError("TAKEN", "This number is already used by another account");
  await withTenant(SYSTEM_CONTEXT, (tx) => tx.update(authUser).set({ phoneEnc: pending.phoneEnc, phoneHash: pending.phoneHash, updatedAt: new Date() }).where(eq(authUser.id, user.id)));
  await authAudit("auth.phone_added", user.id, metaOf(headers), { phoneLast4: last4(phone) });
  // The number is saved; a failed notice must not make it look as if adding it failed.
  try {
    await getEmail().send({
      to: user.email,
      subject: "A mobile number was added to your account",
      text: `A mobile number ending ${last4(phone)} can now be used to sign in with a code sent by SMS.\nIf this was not you, remove it on your Security page and tell your administrator.`,
    });
  } catch (err) {
    logger.error("phone added, but the notice email failed", { error: err instanceof Error ? err.message : String(err) });
  }
  return { last4: last4(phone) };
}

export async function removePhone(headers: Headers): Promise<void> {
  const { user } = await signedInUser(headers);
  await withTenant(SYSTEM_CONTEXT, (tx) => tx.update(authUser).set({ phoneEnc: null, phoneHash: null, updatedAt: new Date() }).where(eq(authUser.id, user.id)));
  await authAudit("auth.phone_removed", user.id, metaOf(headers));
}

/** The last four digits of the signed-in person's number, for the Security page. */
export async function myPhoneLast4(userId: string): Promise<string | null> {
  const [u] = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select({ enc: authUser.phoneEnc }).from(authUser).where(eq(authUser.id, userId)));
  if (!u?.enc) return null;
  return last4(await getFieldCrypto().decrypt(u.enc));
}

