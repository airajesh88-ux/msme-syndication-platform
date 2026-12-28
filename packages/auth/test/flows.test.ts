import { afterAll, describe, expect, it } from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { authSession, authUser, closeDb, devOutbox, getDb, invitations } from "@msme/db";
import { inviteUser, loadPrincipal, setUserStatus } from "@msme/core";
import { acceptInvitation, checkSessionRules, lookupInvitation, sendInvitationCode, stepUpWithTotp, passwordProblems } from "../src";
import { ctxFor, orgId, userId } from "./helpers";
import { Browser, totp } from "./http";

const PW = "Synthetic-Pass-2026!";
afterAll(() => closeDb());

async function latestMail(to: string) {
  const [m] = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, to)).orderBy(desc(devOutbox.createdAt)).limit(1);
  return m?.body ?? "";
}

async function enrolTotp(b: Browser, password = PW) {
  const en = await b.call("/two-factor/enable", { password });
  expect(en.status).toBe(200);
  const secret = new URL(en.json.totpURI).searchParams.get("secret")!;
  const ok = await stepUpWithTotp(b.headers(), totp(secret));
  expect(ok.ok).toBe(true);
  return { secret, backupCodes: en.json.backupCodes as string[] };
}

async function sessionRow(email: string) {
  const id = await userId(email);
  const [s] = await getDb().select().from(authSession).where(eq(authSession.userId, id)).orderBy(desc(authSession.createdAt)).limit(1);
  return s!;
}

describe("staff sign-in with password and authenticator app (M1)", () => {
  const email = "structuring@arranger.example.test";
  let secret = "";

  it("signs in with password, enrols TOTP, and records the second factor on the session", async () => {
    const b = new Browser();
    const r = await b.call("/sign-in/email", { email, password: PW });
    expect(r.status).toBe(200);
    // Before enrolment the guard sends staff to set-up.
    let s = await sessionRow(email);
    const p = await loadPrincipal({ userId: s.userId, mfaVerifiedAt: null });
    expect(checkSessionRules({ createdAt: s.createdAt, updatedAt: s.updatedAt, mfaVerifiedAt: null }, p!, false)).toBe("mfa_enrol");
    ({ secret } = await enrolTotp(b));
    s = await sessionRow(email);
    expect(s.mfaVerifiedAt).not.toBeNull();
    const [u] = await getDb().select().from(authUser).where(eq(authUser.email, email));
    expect(u!.twoFactorEnabled).toBe(true);
  });

  it("then needs the code at every sign-in", async () => {
    const b = new Browser();
    const r = await b.call("/sign-in/email", { email, password: PW });
    expect(r.json.twoFactorRedirect).toBe(true);
    const bad = await b.call("/two-factor/verify-totp", { code: "000000" });
    expect(bad.status).toBe(401);
    const ok = await b.call("/two-factor/verify-totp", { code: totp(secret) });
    expect(ok.status).toBe(200);
    const s = await sessionRow(email);
    expect(s.authMethod).toBe("password+totp");
    expect(s.mfaVerifiedAt).not.toBeNull();
  });

  it("step-up refreshes the MFA time; a wrong step-up code is refused and logged", async () => {
    const b = new Browser();
    await b.call("/sign-in/email", { email, password: PW });
    await b.call("/two-factor/verify-totp", { code: totp(secret) });
    const before = (await getDb().select().from(authUser).where(eq(authUser.email, email)))[0]!.failedSignInCount ?? 0;
    const bad = await stepUpWithTotp(b.headers(), "123456");
    expect(bad.ok).toBe(false);
    // One wrong code counts once toward the lockout (not twice: hook and caller).
    const after = (await getDb().select().from(authUser).where(eq(authUser.email, email)))[0]!.failedSignInCount ?? 0;
    expect(after - before).toBe(1);
    const logged = await getDb().execute(sql`select count(*)::int n from audit_events where action = 'auth.step_up.failed'`);
    expect((logged.rows[0] as { n: number }).n).toBeGreaterThan(0);
  });
});

describe("lockout and rate limits (M1)", () => {
  it("locks the account for 15 minutes after 5 failed passwords and alerts risk", async () => {
    const email = "committee@arranger.example.test";
    const b = new Browser("203.0.113.55");
    for (let i = 0; i < 5; i++) await b.call("/sign-in/email", { email, password: "wrong-password-123" });
    // While locked, even the right password gets the same answer as a wrong one (no account-state leak).
    const wrong = await new Browser("203.0.113.56").call("/sign-in/email", { email: "nobody@arranger.example.test", password: "wrong-password-123" });
    const r = await b.call("/sign-in/email", { email, password: PW });
    expect(r.status).toBe(401);
    expect(r.status).toBe(wrong.status);
    expect(r.json).toEqual(wrong.json);
    const [u] = await getDb().select().from(authUser).where(eq(authUser.email, email));
    expect(u!.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    const alert = await getDb().execute(sql`select count(*)::int n from audit_events where action = 'security.alert.account_locked' and entity_id = ${u!.id}`);
    expect((alert.rows[0] as { n: number }).n).toBe(1);
    // Unlock for other tests.
    await getDb().update(authUser).set({ lockedUntil: null, failedSignInCount: 0 }).where(eq(authUser.id, u!.id));
  });

  it("deactivated users cannot sign in and lose their sessions", async () => {
    const email = "support@arranger.example.test";
    const b = new Browser();
    expect((await b.call("/sign-in/email", { email, password: PW })).status).toBe(200);
    const admin = await ctxFor("admin@arranger.example.test");
    await setUserStatus(admin, await userId(email), "deactivated", "Left the company");
    expect(await getDb().select().from(authSession).where(eq(authSession.userId, await userId(email)))).toHaveLength(0);
    const again = await new Browser().call("/sign-in/email", { email, password: PW });
    expect(again.status).toBe(401);
    expect(again.json).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    // A code is not sent either, but the answer looks the same as for an active account.
    const otp = await new Browser().call("/email-otp/send-verification-otp", { email, type: "sign-in" });
    expect(otp.status).toBe(200);
    await setUserStatus(admin, await userId(email), "active", "Rejoined for test");
  });

  it("self sign-up is disabled (invite only)", async () => {
    const r = await new Browser().call("/sign-up/email", { email: "intruder@example.test", password: "Some-Long-Password-1", name: "Intruder" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await getDb().select().from(authUser).where(eq(authUser.email, "intruder@example.test"))).toHaveLength(0);
  });
});

describe("session rules (M1)", () => {
  it("staff sessions expire after 15 idle minutes and 10 hours in total; lenders after 30 minutes", async () => {
    const staff = await loadPrincipal({ userId: await userId("rm@arranger.example.test"), mfaVerifiedAt: null });
    const lender = await loadPrincipal({ userId: await userId("lender.credit@bank.example.test"), mfaVerifiedAt: null });
    const now = Date.now();
    const s = (idleMin: number, ageH: number) => ({ createdAt: new Date(now - ageH * 3_600_000), updatedAt: new Date(now - idleMin * 60_000), mfaVerifiedAt: new Date() });
    expect(checkSessionRules(s(14, 1), staff!, true, now)).toBe("ok");
    expect(checkSessionRules(s(16, 1), staff!, true, now)).toBe("idle");
    expect(checkSessionRules(s(1, 10.5), staff!, true, now)).toBe("expired");
    expect(checkSessionRules(s(20, 1), lender!, true, now)).toBe("ok");
    expect(checkSessionRules(s(31, 1), lender!, true, now)).toBe("idle");
  });

  it("borrower admins need a second factor; other borrower users do not", async () => {
    const admin = await loadPrincipal({ userId: await userId("owner@castings.example.test"), mfaVerifiedAt: null });
    const finance = await loadPrincipal({ userId: await userId("accounts@castings.example.test"), mfaVerifiedAt: null });
    const s = { createdAt: new Date(), updatedAt: new Date(), mfaVerifiedAt: null };
    expect(checkSessionRules(s, admin!, false)).toBe("mfa_enrol");
    expect(checkSessionRules(s, admin!, true)).toBe("mfa_verify");
    expect(checkSessionRules(s, finance!, false)).toBe("ok");
  });

  it("a principal with no membership gets the strictest rules, not unlimited ones", () => {
    const now = Date.now();
    const none = { memberships: [] };
    expect(checkSessionRules({ createdAt: new Date(now), updatedAt: new Date(now - 16 * 60_000), mfaVerifiedAt: new Date() }, none, true, now)).toBe("idle");
    expect(checkSessionRules({ createdAt: new Date(now), updatedAt: new Date(now), mfaVerifiedAt: null }, none, false, now)).toBe("mfa_enrol");
  });
});

describe("borrower one-time code sign-in (M1)", () => {
  it("emails a code and signs in with it", async () => {
    const email = "accounts@castings.example.test";
    const b = new Browser("203.0.113.77");
    expect((await b.call("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
    const code = (await latestMail(email)).match(/\b(\d{6})\b/)![1]!;
    const r = await b.call("/sign-in/email-otp", { email, otp: code });
    expect(r.status).toBe(200);
    expect((await sessionRow(email)).authMethod).toBe("email_otp");
  });

  it("does not create accounts for unknown emails", async () => {
    const b = new Browser("203.0.113.78");
    await b.call("/email-otp/send-verification-otp", { email: "stranger@example.test", type: "sign-in" });
    expect(await latestMail("stranger@example.test")).toBe("");
  });
});

describe("invitations (M1)", () => {
  it("lender invitation: single use, creates account and membership, then MFA is required", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const email = "credit2@bank.example.test";
    await inviteUser(admin, { orgId: await orgId("Demo Bank Ltd (synthetic)"), email, name: "Second Credit", roleKey: "lender_credit" });
    const token = (await latestMail(email)).match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
    expect((await lookupInvitation(token)).state).toBe("valid");
    const b = new Browser();
    await expect(acceptInvitation({ token, password: "short", headers: b.headers() })).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    const r = await acceptInvitation({ token, password: "Lender-Strong-Pass-77", headers: b.headers() }).catch((e) => e);
    // Outside a Next request the sign-in cookie cannot be set, but the account must exist.
    expect(r?.code).toBeUndefined();
    expect((await lookupInvitation(token)).state).toBe("used");
    await expect(acceptInvitation({ token, password: "Lender-Strong-Pass-77", headers: b.headers() })).rejects.toMatchObject({ code: "INVITE_INVALID" });
    const signIn = await new Browser().call("/sign-in/email", { email, password: "Lender-Strong-Pass-77" });
    expect(signIn.status).toBe(200);
    const p = await loadPrincipal({ userId: await userId(email), mfaVerifiedAt: null });
    expect(p?.activeOrgType).toBe("lender");
    expect(checkSessionRules({ createdAt: new Date(), updatedAt: new Date(), mfaVerifiedAt: null }, p!, false)).toBe("mfa_enrol");
  });

  it("expired invitations are refused", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const email = "late@bank.example.test";
    await inviteUser(admin, { orgId: await orgId("Demo Bank Ltd (synthetic)"), email, name: "Late Person", roleKey: "lender_viewer" });
    const token = (await latestMail(email)).match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
    await getDb().update(invitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invitations.email, email));
    expect((await lookupInvitation(token)).state).toBe("expired");
    await expect(acceptInvitation({ token, password: "Another-Strong-Pass-1", headers: new Browser().headers() })).rejects.toMatchObject({ code: "INVITE_INVALID" });
  });

  it("borrower invitation needs the emailed code", async () => {
    const rm = await ctxFor("rm@arranger.example.test");
    const email = "director@castings.example.test";
    await inviteUser(rm, { orgId: await orgId("Precision Castings Pvt Ltd (synthetic)"), email, name: "Castings Director", roleKey: "borrower_finance" });
    const token = (await latestMail(email)).match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
    await expect(acceptInvitation({ token, password: "Borrower-Strong-Pass-9", code: "000000", headers: new Browser().headers() })).rejects.toMatchObject({ code: "BAD_CODE" });
    await sendInvitationCode(token);
    const code = (await latestMail(email)).match(/\b(\d{6})\b/)![1]!;
    // A weak password is refused before the code is checked, so the same code still works afterwards.
    await expect(acceptInvitation({ token, password: "director-castings-1", code, headers: new Browser().headers() })).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    await acceptInvitation({ token, password: "Borrower-Strong-Pass-9", code, headers: new Browser().headers() }).catch(() => undefined);
    expect((await lookupInvitation(token)).state).toBe("used");
  });
});

describe("forgotten password", () => {
  it("emails a one-hour reset link; the new password must follow the rules; the link works once", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const email = "forgetful@bank.example.test";
    await inviteUser(admin, { orgId: await orgId("Demo Bank Ltd (synthetic)"), email, name: "Forgetful Person", roleKey: "lender_viewer" });
    const token = (await latestMail(email)).match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
    await acceptInvitation({ token, password: "First-Strong-Pass-55", headers: new Browser().headers() }).catch(() => undefined);
    const b = new Browser("203.0.113.91");
    expect((await b.call("/request-password-reset", { email, redirectTo: "/reset-password" })).status).toBe(200);
    const link = (await latestMail(email)).match(/\/reset-password\/([A-Za-z0-9_-]+)/);
    expect(link).not.toBeNull();
    const resetToken = link![1]!;
    const weak = await b.call("/reset-password", { newPassword: "password1234", token: resetToken });
    expect(weak.status).toBe(400);
    expect((await b.call("/reset-password", { newPassword: "Second-Strong-Pass-66", token: resetToken })).status).toBe(200);
    expect((await b.call("/reset-password", { newPassword: "Third-Strong-Pass-77", token: resetToken })).status).toBe(400);
    expect((await new Browser("203.0.113.92").call("/sign-in/email", { email, password: "Second-Strong-Pass-66" })).status).toBe(200);
  });
});

describe("password rules", () => {
  it("rejects short, common and email-based passwords", () => {
    expect(passwordProblems("short")).toContain("Use at least 12 characters");
    expect(passwordProblems("password1234")).toContain("This password is too common");
    expect(passwordProblems("ravi-the-best-1", { email: "ravi@x.test" })).toContain("Do not include your email name");
    expect(passwordProblems("A-good-long-passphrase-42")).toEqual([]);
  });
});
