import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { authUser, authVerification, signupThrottle, SYSTEM_CONTEXT, withTenant, SIGNUP_PROFILE_TYPES, type SignupProfileType } from "@msme/db";
import { createSignupDraftTx, DomainError, getEmail, isFlagEnabled, logger } from "@msme/core";
import { getAuth } from "./auth";
import { authAudit } from "./audit-hooks";
import { isBreachedPassword, passwordProblems } from "./passwords";
import { clientIp } from "@msme/config";

/**
 * Self sign-up (onboarding redesign). The person proves they control the email address with a
 * six-digit code before any account exists. The screens never say whether an address already has
 * an account; the email does, so only the owner of the address learns it.
 */

const CODE_TTL_MS = 10 * 60_000;
const MAX_CODE_ATTEMPTS = 3;
const LIMITS = { perEmailPerHour: 3, perIpPerHour: 10 } as const;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const otpId = (email: string) => `signup-otp:${sha(email)}`;
const keyed = (kind: string, value: string) => createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "local-only").update(`${kind}:${value}`).digest("hex");
const normalise = (email: string) => email.trim().toLowerCase();

export function isSignupProfile(v: string): v is SignupProfileType {
  return (SIGNUP_PROFILE_TYPES as readonly string[]).includes(v);
}

async function assertOpen() {
  if (!(await isFlagEnabled("auth.self_signup"))) throw new DomainError("SIGNUP_OFF", "Sign-up is closed at the moment. Ask your contact at the arranger for an invitation.");
}

/**
 * Counts recent attempts for each key and records this one; refuses once a limit is reached.
 * Returns the ids it recorded, so an attempt that failed on our side can be given back.
 */
export async function throttle(keys: { key: string; limit: number }[]): Promise<string[]> {
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const since = new Date(Date.now() - 60 * 60_000);
    // One attempt at a time per key, so parallel requests cannot all pass the count.
    for (const k of keys) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${k.key}))`);
    for (const k of keys) {
      const r = await tx.execute<{ n: number }>(sql`select count(*)::int n from signup_throttle where key_hash = ${k.key} and created_at > ${since}`);
      if ((r.rows[0]?.n ?? 0) >= k.limit) throw new DomainError("TOO_MANY", "Too many attempts from here. Try again in an hour.");
    }
    const rows = await tx.insert(signupThrottle).values(keys.map((k) => ({ keyHash: k.key }))).returning({ id: signupThrottle.id });
    // Housekeeping: counters older than a day are no longer needed.
    await tx.delete(signupThrottle).where(lt(signupThrottle.createdAt, new Date(Date.now() - 24 * 60 * 60_000)));
    return rows.map((r) => r.id);
  });
}

/** Gives back attempts recorded by throttle() when the failure was ours (for example, email is down). */
export async function refundThrottle(ids: string[]) {
  if (!ids.length) return;
  await withTenant(SYSTEM_CONTEXT, (tx) => tx.delete(signupThrottle).where(inArray(signupThrottle.id, ids)));
}

/** Sends an email; when the mail service fails, the attempt is given back and the person told plainly. */
export async function sendOrExplain(msg: { to: string; subject: string; text: string }, throttleIds: string[] = []) {
  try {
    await getEmail().send(msg);
  } catch (err) {
    await refundThrottle(throttleIds);
    logger.error("email could not be sent", { error: err instanceof Error ? err.message : String(err) });
    throw new DomainError("EMAIL_DOWN", "We can't send email right now, so no code was sent. Please try again later, or ask your contact at the arranger for help.");
  }
}

export interface StartSignupInput {
  email: string;
  ip?: string | null;
  /** A hidden form field people never fill in; bots often do. */
  trap?: string | null;
}

/** Step 1: email a code. Always answers the same way, whether or not the address has an account. */
export async function startSignup(input: StartSignupInput): Promise<{ ok: true }> {
  await assertOpen();
  const email = normalise(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new DomainError("INVALID", "Enter a valid email address");
  if (input.trap) return { ok: true };
  const throttleIds = await throttle([
    { key: keyed("email", email), limit: LIMITS.perEmailPerHour },
    ...(input.ip ? [{ key: keyed("ip", input.ip), limit: LIMITS.perIpPerHour }] : []),
  ]);
  const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  const [existing] = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email)));
  if (existing) {
    await sendOrExplain(
      {
        to: email,
        subject: "You already have an account",
        text: `Someone (probably you) tried to sign up with this email address, which already has an account.\n\nSign in at ${base}/sign-in, or reset your password at ${base}/forgot-password if you have forgotten it. If this was not you, you can ignore this email.`,
      },
      throttleIds,
    );
    return { ok: true };
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await withTenant(SYSTEM_CONTEXT, async (tx) => {
    await tx.delete(authVerification).where(eq(authVerification.identifier, otpId(email)));
    await tx.insert(authVerification).values({ id: uuidv7(), identifier: otpId(email), value: JSON.stringify({ h: sha(code), attempts: 0 }), expiresAt: new Date(Date.now() + CODE_TTL_MS) });
  });
  await sendOrExplain({ to: email, subject: "Your sign-up code", text: `Your code is ${code}. It expires in 10 minutes.\n\nIf you did not ask for it, ignore this email; no account is created without it.` }, throttleIds);
  return { ok: true };
}

async function checkCode(email: string, code: string): Promise<boolean> {
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    // Locked for the check, so parallel guesses wait their turn and the 3-attempt limit holds.
    const [row] = await tx.select().from(authVerification).where(and(eq(authVerification.identifier, otpId(email)), gt(authVerification.expiresAt, new Date()))).for("update");
    if (!row) return false;
    const v = JSON.parse(row.value) as { h: string; attempts: number };
    if (v.attempts >= MAX_CODE_ATTEMPTS) return false;
    const ok = timingSafeEqual(Buffer.from(v.h), Buffer.from(sha(code.trim())));
    if (ok) await tx.delete(authVerification).where(eq(authVerification.id, row.id));
    else await tx.update(authVerification).set({ value: JSON.stringify({ ...v, attempts: v.attempts + 1 }) }).where(eq(authVerification.id, row.id));
    return ok;
  });
}

export interface CompleteSignupInput {
  email: string;
  code: string;
  name: string;
  password: string;
  profileType: string;
  orgName?: string | null;
  headers: Headers;
}

/** Step 2: with the right code, create the account and its draft profile, then sign in. */
export async function completeSignup(input: CompleteSignupInput) {
  await assertOpen();
  const email = normalise(input.email);
  const name = input.name.trim();
  const ip = clientIp(input.headers);
  const meta = { ip, userAgent: input.headers.get("user-agent") };
  if (!isSignupProfile(input.profileType)) throw new DomainError("INVALID", "Pick borrower, lender or referral partner");
  if (name.length < 2 || name.length > 120) throw new DomainError("INVALID", "Enter your full name");
  const orgName = input.orgName?.trim() || null;
  if (orgName && (orgName.length < 3 || orgName.length > 160)) throw new DomainError("INVALID", "Organisation names are 3 to 160 characters");
  // Check the password before spending a code attempt on it.
  const problems = passwordProblems(input.password, { email, name });
  if (problems.length) throw new DomainError("WEAK_PASSWORD", problems.join(". "));
  if (process.env.CHECK_BREACHED_PASSWORDS === "true" && (await isBreachedPassword(input.password))) {
    throw new DomainError("BREACHED_PASSWORD", "This password appears in known data breaches. Choose another.");
  }
  if (!(await checkCode(email, input.code))) {
    await authAudit("signup.code_failed", null, meta);
    throw new DomainError("BAD_CODE", "That code is not right or has expired. Ask for a new code.");
  }
  const auth = getAuth();
  const ctx = await auth.$context;
  const [existing] = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email)));
  if (existing) throw new DomainError("ACCOUNT_EXISTS", "You already have an account with this email. Sign in instead.");
  const hash = await ctx.password.hash(input.password);
  const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: true }, { method: "admin" });
  await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
  await withTenant(SYSTEM_CONTEXT, (tx) => createSignupDraftTx(tx, { userId: user.id, email, contactName: name, profileType: input.profileType as SignupProfileType, orgName }, meta));
  await auth.api.signInEmail({ body: { email, password: input.password }, headers: input.headers });
  return { userId: user.id };
}
