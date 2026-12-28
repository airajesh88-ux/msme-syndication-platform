import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { emailOTP, genericOAuth, twoFactor } from "better-auth/plugins";
import { and, eq, isNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import {
  authAccount,
  authPasskey,
  authRateLimit,
  authSession,
  authTwoFactor,
  authUser,
  authVerification,
  getDb,
  SYSTEM_CONTEXT,
  withTenant,
} from "@msme/db";
import { getEmail, getSms } from "@msme/core";
import { currentPhoneRequest, OTP_TEMPLATE_ID } from "./phone-context";
import { isBreachedPassword, passwordProblems } from "./passwords";
import { authAudit, findUserByEmail, findUserById, isLocked, recordFailure, resetFailures } from "./audit-hooks";
import { clientIp } from "@msme/config";

const MFA_PATHS = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code", "/passkey/verify-authentication"]);

function methodFor(path: string | undefined): string {
  if (!path) return "unknown";
  if (path.startsWith("/sign-in/email-otp") && currentPhoneRequest()) return "phone_otp";
  if (path.startsWith("/two-factor")) return "password+totp";
  if (path.startsWith("/passkey")) return "passkey";
  if (path.startsWith("/sign-in/email-otp")) return "email_otp";
  if (path.startsWith("/oauth2") || path.startsWith("/sign-in/oauth2")) return "sso";
  if (path.startsWith("/sign-in/email")) return "password";
  return path;
}

async function markFirstPasskeyVerified(userId: string, sessionId: string | null) {
  if (!sessionId) return;
  await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [u] = await tx.select({ totp: authUser.twoFactorEnabled }).from(authUser).where(eq(authUser.id, userId));
    const keys = await tx.select({ id: authPasskey.id }).from(authPasskey).where(eq(authPasskey.userId, userId));
    if (u?.totp || keys.length !== 1) return;
    await tx.update(authSession).set({ mfaVerifiedAt: new Date() }).where(and(eq(authSession.id, sessionId), eq(authSession.userId, userId), isNull(authSession.mfaVerifiedAt)));
  });
}

function meta(ctx: { request?: Request; headers?: Headers } | undefined) {
  const h = ctx?.headers ?? ctx?.request?.headers;
  return {
    ip: clientIp(h),
    userAgent: h?.get("user-agent") ?? null,
  };
}

function buildAuth() {
  const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  const isProd = process.env.NODE_ENV === "production";
  const oidcConfigured = Boolean(process.env.STAFF_OIDC_DISCOVERY_URL && process.env.STAFF_OIDC_CLIENT_ID && process.env.STAFF_OIDC_CLIENT_SECRET);

  return betterAuth({
    appName: "MSME Syndication",
    baseURL,
    secret: process.env.BETTER_AUTH_SECRET,
    trustedOrigins: [baseURL],
    telemetry: { enabled: false },
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: {
        user: authUser,
        session: authSession,
        account: authAccount,
        verification: authVerification,
        twoFactor: authTwoFactor,
        passkey: authPasskey,
        rateLimit: authRateLimit,
      },
    }),
    advanced: {
      database: { generateId: () => uuidv7() },
      useSecureCookies: isProd,
      cookiePrefix: "msme",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: isProd },
      // Vercel sets x-vercel-forwarded-for itself; elsewhere the proxy in front must overwrite x-forwarded-for.
      ipAddress: { ipAddressHeaders: ["x-vercel-forwarded-for", "x-forwarded-for", "x-real-ip"] },
    },
    // Invite-only: nobody can self-register (SPEC 5.2). Accounts are created when an invitation is accepted.
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      requireEmailVerification: true,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await getEmail().send({ to: user.email, subject: "Reset your password", text: `Use this link within 1 hour to reset your password:\n${url}` });
      },
    },
    user: {
      additionalFields: {
        status: { type: "string", required: false, input: false, defaultValue: "active" },
        failedSignInCount: { type: "number", required: false, input: false, defaultValue: 0 },
        lockedUntil: { type: "date", required: false, input: false },
      },
    },
    session: {
      // Rolling expiry: the cookie lives at most 30 idle minutes; stricter group rules and the
      // absolute limit are enforced on every request by the session guard (apps/web/lib/session.ts).
      expiresIn: 60 * 30,
      updateAge: 60,
      // The session guard refreshes sessions itself after checking idle and absolute limits.
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
      additionalFields: {
        mfaVerifiedAt: { type: "date", required: false, input: false },
        authMethod: { type: "string", required: false, input: false },
      },
    },
    rateLimit: {
      enabled: process.env.RATE_LIMIT_ENABLED !== "false",
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/two-factor/verify-totp": { window: 60, max: 10 },
        "/two-factor/verify-backup-code": { window: 60, max: 5 },
        "/email-otp/send-verification-otp": { window: 60, max: 3 },
        "/sign-in/email-otp": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 3 },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, ctx) => {
            const u = await findUserById(session.userId);
            if (!u || u.status !== "active") throw new APIError("FORBIDDEN", { message: "This account is not active" });
            if (isLocked(u)) throw new APIError("TOO_MANY_REQUESTS", { message: "Account locked after failed attempts. Try again in 15 minutes." });
            const path = ctx?.path;
            return {
              data: {
                ...session,
                authMethod: methodFor(path),
                mfaVerifiedAt: path && MFA_PATHS.has(path) ? new Date() : null,
              },
            };
          },
          after: async (session, ctx) => {
            await resetFailures(session.userId);
            await authAudit("auth.sign_in", session.userId, meta(ctx ?? undefined), { method: methodFor(ctx?.path), sessionId: session.id });
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // The same password rules as sign-up for a reset or a change (Better Auth checks only the length).
        if (ctx.path === "/reset-password" || ctx.path === "/change-password") {
          const pw = (ctx.body as { newPassword?: string } | undefined)?.newPassword;
          if (pw) {
            const problems = passwordProblems(pw);
            if (problems.length) throw new APIError("BAD_REQUEST", { message: problems.join(". "), code: "WEAK_PASSWORD" });
            if (process.env.CHECK_BREACHED_PASSWORDS === "true" && (await isBreachedPassword(pw))) {
              throw new APIError("BAD_REQUEST", { message: "This password appears in known data breaches. Choose another.", code: "BREACHED_PASSWORD" });
            }
          }
        }
        if (ctx.path === "/sign-in/email" || ctx.path === "/sign-in/email-otp" || ctx.path === "/email-otp/send-verification-otp") {
          const email = (ctx.body as { email?: string } | undefined)?.email;
          if (email) {
            const u = await findUserByEmail(email);
            // A locked or inactive account is refused before any credential is checked, with the same
            // answer a wrong password or code gets, so nobody can learn an account's state from its email.
            if (u && (isLocked(u) || u.status !== "active")) {
              if (ctx.path === "/email-otp/send-verification-otp") return ctx.json({ success: true });
              if (ctx.path === "/sign-in/email-otp") throw new APIError("BAD_REQUEST", { message: "Invalid OTP", code: "INVALID_OTP" });
              throw new APIError("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });
            }
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        const failed = returned instanceof APIError;
        const m = meta(ctx);
        if (ctx.path === "/sign-in/email") {
          const email = (ctx.body as { email?: string } | undefined)?.email;
          const u = email ? await findUserByEmail(email) : null;
          // Attempts while locked or inactive were refused unchecked: they neither count nor extend the lock.
          if (failed && u && (returned as APIError).status !== "TOO_MANY_REQUESTS" && !isLocked(u) && u.status === "active") await recordFailure(u.id, m, "password");
          if (failed && !u) await authAudit("auth.sign_in.failed", null, m, { reason: "unknown email" });
          if (!failed && u && (returned as { twoFactorRedirect?: boolean })?.twoFactorRedirect) await authAudit("auth.sign_in.mfa_pending", u.id, m);
        }
        if (ctx.path === "/sign-in/email-otp" && failed) {
          const email = (ctx.body as { email?: string } | undefined)?.email;
          const u = email ? await findUserByEmail(email) : null;
          if (u && !isLocked(u) && u.status === "active") await recordFailure(u.id, m, "otp");
        }
        if ((ctx.path === "/two-factor/verify-totp" || ctx.path === "/two-factor/verify-backup-code") && failed) {
          const userId = ctx.context.session?.user.id;
          if (userId) await recordFailure(userId, m, "totp");
          else await authAudit("auth.sign_in.failed", null, m, { reason: "bad second factor" });
        }
        if (!failed) {
          const userId = ctx.context.session?.user.id ?? null;
          const tracked: Record<string, string> = {
            "/sign-out": "auth.sign_out",
            "/two-factor/enable": "auth.mfa.totp_enrolment_started",
            "/two-factor/disable": "auth.mfa.totp_removed",
            "/passkey/verify-registration": "auth.mfa.passkey_added",
            "/passkey/delete-passkey": "auth.mfa.passkey_removed",
            "/change-password": "auth.password_changed",
            "/reset-password": "auth.password_reset",
            "/revoke-session": "session.revoked_by_owner",
            "/revoke-other-sessions": "session.others_revoked_by_owner",
          };
          if (tracked[ctx.path]) await authAudit(tracked[ctx.path]!, userId, m);
          // First second factor set up as a passkey: registering it needed the device's own check
          // (fingerprint, face or PIN), so, as with a freshly confirmed authenticator code, it counts
          // as this session's second factor and the person is not asked to use it again straight away.
          if (ctx.path === "/passkey/verify-registration" && userId) await markFirstPasskeyVerified(userId, ctx.context.session?.session.id ?? null);
        }
      }),
    },
    plugins: [
      twoFactor({
        issuer: "MSME Syndication",
        allowPasswordless: true,
        totpOptions: { digits: 6, period: 30 },
        backupCodeOptions: { amount: 10, length: 10 },
        accountLockout: { enabled: true, maxFailedAttempts: 5, durationSeconds: 900 },
      }),
      passkey({
        rpID: new URL(baseURL).hostname,
        rpName: "MSME Syndication",
        origin: baseURL,
        // The device must check that it is the owner (fingerprint, face or PIN) when a passkey is made.
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      }),
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        disableSignUp: true,
        async sendVerificationOTP({ email, otp, type }) {
          const byPhone = currentPhoneRequest();
          if (byPhone && type === "sign-in") {
            await getSms().sendSms({ to: byPhone.phone, templateId: OTP_TEMPLATE_ID(), text: `${otp} is your MSME Syndication sign-in code. It expires in 5 minutes. Do not share it.` });
            return;
          }
          await getEmail().send({
            to: email,
            subject: "Your sign-in code",
            text: `Your one-time code is ${otp}. It expires in 5 minutes. ${type === "sign-in" ? "" : `(${type})`}\nIf you did not ask for it, ignore this email.`,
          });
        },
      }),
      ...(oidcConfigured
        ? [
            genericOAuth({
              config: [
                {
                  providerId: process.env.STAFF_OIDC_PROVIDER_ID ?? "staff-sso",
                  discoveryUrl: process.env.STAFF_OIDC_DISCOVERY_URL!,
                  clientId: process.env.STAFF_OIDC_CLIENT_ID!,
                  clientSecret: process.env.STAFF_OIDC_CLIENT_SECRET!,
                  scopes: ["openid", "email", "profile"],
                  pkce: true,
                  // Only staff who were invited (and so already have an account) can use SSO.
                  disableImplicitSignUp: true,
                  disableSignUp: true,
                },
              ],
            }),
          ]
        : []),
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof buildAuth>;
const g = globalThis as unknown as { __msmeAuth?: Auth };

export function getAuth(): Auth {
  if (!g.__msmeAuth) g.__msmeAuth = buildAuth();
  return g.__msmeAuth;
}
