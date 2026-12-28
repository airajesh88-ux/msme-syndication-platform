import { afterAll, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  authUser,
  changeRequests,
  closeDb,
  devOutbox,
  getDb,
  invitations,
  leads,
  lenders,
  memberships,
  referralPartners,
  signupApplications,
  withTenant,
} from "@msme/db";
import {
  approveChangeRequest,
  approveSignup,
  getSignup,
  inviteUser,
  listSignups,
  loadPrincipal,
  mySignup,
  rejectChangeRequest,
  rejectSignup,
  resendInvitation,
  restartMySignup,
  saveMySignup,
  setAdapters,
  setFlag,
  submitMySignup,
  acceptPlatformTerms,
} from "@msme/core";
import { acceptInvitation, completeSignup, ensureOwnerInvitation, lookupInvitation, startSignup, stepUpWithTotp } from "../src";
import { ctxFor, dbError, orgId, userId } from "./helpers";
import { Browser, totp } from "./http";

afterAll(() => closeDb());

async function mails(to: string) {
  return getDb().select().from(devOutbox).where(eq(devOutbox.recipient, to)).orderBy(desc(devOutbox.createdAt));
}
const codeIn = (body: string) => body.match(/\b(\d{6})\b/)![1]!;

/** Signs up through both steps (the cookie can't be set outside Next, so the sign-in error is ignored). */
async function signUp(email: string, profileType: string, opts: { name?: string; orgName?: string; ip?: string } = {}) {
  await startSignup({ email, ip: opts.ip ?? `192.0.2.${Math.floor(Math.random() * 250)}` });
  const code = codeIn((await mails(email))[0]!.body);
  await completeSignup({ email, code, name: opts.name ?? "Self Signup", password: "Signup-Strong-Pass-42", profileType, orgName: opts.orgName, headers: new Browser().headers() }).catch((e) => {
    if (e?.code) throw e;
  });
  return userId(email);
}

/** Sign in, enrol an authenticator app, accept terms and fill the profile, ready to send. */
async function readyToSend(email: string, details: Record<string, unknown>, orgName: string) {
  const uid = await userId(email);
  const b = new Browser();
  expect((await b.call("/sign-in/email", { email, password: "Signup-Strong-Pass-42" })).status).toBe(200);
  const en = await b.call("/two-factor/enable", { password: "Signup-Strong-Pass-42" });
  const secret = new URL(en.json.totpURI).searchParams.get("secret")!;
  expect((await stepUpWithTotp(b.headers(), totp(secret))).ok).toBe(true);
  await saveMySignup(uid, { orgName, contactName: "Self Signup", details });
  const c = await mySignup(uid);
  await acceptPlatformTerms({ userId: uid, version: c!.terms.version });
  return uid;
}

const BORROWER = { city: "Pune", sector: "Engineering", turnoverBand: "₹5–25 crore", amountRupees: 25_000_000, purpose: "Working capital" };

describe("self sign-up: proving the email address", () => {
  it("emails a code, and never reveals on screen whether the address has an account", async () => {
    await expect(startSignup({ email: "new.person@forge.example.test", ip: "198.51.100.2" })).resolves.toEqual({ ok: true });
    expect((await mails("new.person@forge.example.test"))[0]!.subject).toBe("Your sign-up code");
    await expect(startSignup({ email: "owner@castings.example.test", ip: "198.51.100.2" })).resolves.toEqual({ ok: true });
    const m = (await mails("owner@castings.example.test"))[0]!;
    expect(m.subject).toBe("You already have an account");
    expect(m.body).not.toMatch(/\b\d{6}\b/);
  });

  it("ignores the hidden trap field that only bots fill in", async () => {
    await startSignup({ email: "bot@spam.example.test", ip: "198.51.100.3", trap: "https://spam" });
    expect(await mails("bot@spam.example.test")).toHaveLength(0);
  });

  it("limits codes per email address and per network address", async () => {
    const email = "eager@forge.example.test";
    for (let i = 0; i < 3; i++) await startSignup({ email, ip: `198.51.100.${10 + i}` });
    await expect(startSignup({ email, ip: "198.51.100.20" })).rejects.toMatchObject({ code: "TOO_MANY" });
    for (let i = 0; i < 10; i++) await startSignup({ email: `crowd${i}@forge.example.test`, ip: "198.51.100.30" });
    await expect(startSignup({ email: "crowd99@forge.example.test", ip: "198.51.100.30" })).rejects.toMatchObject({ code: "TOO_MANY" });
    const stored = await getDb().execute(sql`select key_hash from signup_throttle limit 50`);
    // Only keyed hashes are kept, never the address itself.
    expect(JSON.stringify(stored.rows)).not.toContain("forge.example.test");
  });

  it("refuses a weak password before using up a code attempt, and allows three wrong codes at most", async () => {
    const email = "careful@forge.example.test";
    await startSignup({ email, ip: "198.51.100.40" });
    const code = codeIn((await mails(email))[0]!.body);
    const base = { email, name: "Careful Person", profileType: "borrower", headers: new Browser().headers() };
    await expect(completeSignup({ ...base, code, password: "short" })).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    for (let i = 0; i < 3; i++) await expect(completeSignup({ ...base, code: "000000", password: "Steady-Strong-Pass-1" })).rejects.toMatchObject({ code: "BAD_CODE" });
    await expect(completeSignup({ ...base, code, password: "Steady-Strong-Pass-1" })).rejects.toMatchObject({ code: "BAD_CODE" });
    expect(await getDb().select().from(authUser).where(eq(authUser.email, email))).toHaveLength(0);
  });

  it("with the right code creates the account, signed in, with a draft profile and no access to anything", async () => {
    const uid = await signUp("founder@forge.example.test", "borrower", { orgName: "Forge Works (synthetic)" });
    const [u] = await getDb().select().from(authUser).where(eq(authUser.id, uid));
    expect(u!.emailVerified).toBe(true);
    expect(await loadPrincipal({ userId: uid, mfaVerifiedAt: null })).toBeNull();
    const c = await mySignup(uid);
    expect(c!.application.status).toBe("draft");
    expect(c!.application.orgName).toBe("Forge Works (synthetic)");
    // The applicant's own database view: its application only, and no business data.
    const seen = await withTenant({ userId: uid, orgId: null, platform: false }, async (tx) => ({
      apps: (await tx.execute(sql`select user_id from signup_applications`)).rows as { user_id: string }[],
      deals: (await tx.execute(sql`select count(*)::int n from deals`)).rows[0] as { n: number },
      leadsSeen: (await tx.execute(sql`select count(*)::int n from leads`)).rows[0] as { n: number },
    }));
    expect(seen.apps.every((a) => a.user_id === uid)).toBe(true);
    expect(seen.deals.n).toBe(0);
    expect(seen.leadsSeen.n).toBe(0);
    // And a second sign-up with the same address is refused.
    await startSignup({ email: "founder@forge.example.test", ip: "198.51.100.41" });
    expect((await mails("founder@forge.example.test"))[0]!.subject).toBe("You already have an account");
  });

  it("is refused when sign-up is switched off", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    await setFlag(admin, { key: "auth.self_signup", enabled: false });
    await expect(startSignup({ email: "closed@forge.example.test", ip: "198.51.100.50" })).rejects.toMatchObject({ code: "SIGNUP_OFF" });
    await setFlag(admin, { key: "auth.self_signup", enabled: true });
  });
});

describe("self sign-up: the profile checklist", () => {
  it("cannot be sent until the second factor, details and terms are done; then cannot be edited", async () => {
    const email = "checklist@forge.example.test";
    const uid = await signUp(email, "borrower");
    await expect(submitMySignup(uid)).rejects.toMatchObject({ code: "INCOMPLETE" });
    await expect(saveMySignup(uid, { orgName: "Checklist Forgings (synthetic)", contactName: "C", details: { city: "Pune" } })).rejects.toThrow();
    await readyToSend(email, BORROWER, "Checklist Forgings (synthetic)");
    const c = await mySignup(uid);
    expect(c!.steps.filter((s) => s.key !== "submit").every((s) => s.done)).toBe(true);
    expect(c!.canSubmit).toBe(true);
    await submitMySignup(uid);
    expect((await mySignup(uid))!.application.status).toBe("submitted");
    await expect(saveMySignup(uid, { orgName: "Changed name", contactName: "Self Signup", details: BORROWER })).rejects.toMatchObject({ code: "NOT_DRAFT" });
    // Staff were told.
    expect((await mails("rm@arranger.example.test"))[0]!.subject).toContain("Checklist Forgings");
  });

  it("an applicant cannot approve themselves in the database", async () => {
    const email = "sneaky@forge.example.test";
    const uid = await signUp(email, "lender");
    const msg = await dbError(
      withTenant({ userId: uid, orgId: null, platform: false }, (tx) => tx.update(signupApplications).set({ status: "approved" }).where(eq(signupApplications.userId, uid))),
    );
    expect(msg).toMatch(/row-level security|violates/);
    const msg2 = await dbError(
      withTenant({ userId: uid, orgId: null, platform: false }, (tx) => tx.update(signupApplications).set({ decisionReason: "self" }).where(eq(signupApplications.userId, uid))),
    );
    expect(msg2).toMatch(/only the platform/);
  });

  it("a referral partner may send without a second factor (recommended, not required)", async () => {
    const uid = await signUp("solo@ca2.example.test", "partner");
    await saveMySignup(uid, { orgName: "Solo CA Associates (synthetic)", contactName: "Solo", details: { partnerKind: "chartered_accountant", city: "Nagpur" } });
    await acceptPlatformTerms({ userId: uid, version: (await mySignup(uid))!.terms.version });
    expect((await mySignup(uid))!.canSubmit).toBe(true);
    await submitMySignup(uid);
  });
});

describe("self sign-up: staff review", () => {
  it("only reviewers see the queue", async () => {
    await expect(listSignups(await ctxFor("analyst@arranger.example.test"), "open")).rejects.toThrow();
    const rows = await listSignups(await ctxFor("rm@arranger.example.test"), "open");
    expect(rows.some((r) => r.orgName === "Checklist Forgings (synthetic)")).toBe(true);
  });

  it("a borrower approval goes to a second person, then creates the company, its admin and a lead", async () => {
    const rm = await ctxFor("rm@arranger.example.test");
    const [app] = await getDb().select().from(signupApplications).where(eq(signupApplications.orgName, "Checklist Forgings (synthetic)"));
    const r = await approveSignup(rm, { id: app!.id, reason: "Called the director; matches MCA records" });
    expect(r.status).toBe("approval_pending");
    const crId = (r as { changeRequestId: string }).changeRequestId;
    // The reviewer cannot also be the checker, and a relationship manager is not a checker at all.
    await expect(approveChangeRequest(rm, crId, "ok")).rejects.toThrow();
    const uid = app!.userId;
    expect(await loadPrincipal({ userId: uid, mfaVerifiedAt: null })).toBeNull();
    await approveChangeRequest(await ctxFor("risk@arranger.example.test"), crId, "Checked the call note");
    const p = await loadPrincipal({ userId: uid, mfaVerifiedAt: new Date() });
    expect(p?.activeOrgType).toBe("borrower");
    expect(p?.memberships.some((m) => m.roleKey === "borrower_admin")).toBe(true);
    const [after] = await getDb().select().from(signupApplications).where(eq(signupApplications.id, app!.id));
    expect(after!.status).toBe("approved");
    const [lead] = await getDb().select().from(leads).where(eq(leads.companyName, "Checklist Forgings (synthetic)"));
    expect(lead!.status).toBe("new");
    expect(lead!.requestedAmountPaise).toBe(2_500_000_000n);
    expect((await mails("checklist@forge.example.test"))[0]!.subject).toBe("Your profile is approved");
    const audit = await getDb().execute(sql`select action from audit_events where entity_id = ${app!.id} order by seq`);
    expect((audit.rows as { action: string }[]).map((x) => x.action)).toEqual(expect.arrayContaining(["signup.submitted", "signup.approval_proposed", "signup.approved"]));
  });

  it("a referral partner is approved in one step, with its partner record and agreement", async () => {
    const [app] = await getDb().select().from(signupApplications).where(eq(signupApplications.orgName, "Solo CA Associates (synthetic)"));
    const r = await approveSignup(await ctxFor("admin@arranger.example.test"), { id: app!.id, reason: "Known CA firm" });
    expect(r.status).toBe("approved");
    const [m] = await getDb().select().from(memberships).where(eq(memberships.userId, app!.userId));
    expect(m!.roleKey).toBe("partner_user");
    expect(await getDb().select().from(referralPartners).where(eq(referralPartners.orgId, m!.orgId))).toHaveLength(1);
  });

  it("a lender approval creates the lender record; a checker can send it back to the queue", async () => {
    const email = "treasury@newbank.example.test";
    const uid = await signUp(email, "lender");
    await readyToSend(email, { lenderType: "nbfc", city: "Mumbai", website: "" }, "New Bank Finance (synthetic)");
    await submitMySignup(uid);
    const [app] = await getDb().select().from(signupApplications).where(eq(signupApplications.userId, uid));
    const admin = await ctxFor("admin@arranger.example.test");
    const first = (await approveSignup(admin, { id: app!.id, reason: "Looks right" })) as { changeRequestId: string };
    await rejectChangeRequest(await ctxFor("risk@arranger.example.test"), first.changeRequestId, "Check the RBI registration first");
    expect((await getSignup(admin, app!.id)).application.status).toBe("submitted");
    const second = (await approveSignup(admin, { id: app!.id, reason: "RBI registration checked" })) as { changeRequestId: string };
    await approveChangeRequest(await ctxFor("admin2@arranger.example.test"), second.changeRequestId, "ok");
    const [m] = await getDb().select().from(memberships).where(eq(memberships.userId, uid));
    expect(m!.roleKey).toBe("lender_admin");
    const [l] = await getDb().select().from(lenders).where(eq(lenders.orgId, m!.orgId));
    expect(l!.lenderType).toBe("nbfc");
    const [cr] = await getDb().select().from(changeRequests).where(eq(changeRequests.id, second.changeRequestId));
    expect(cr!.makerId).not.toBe(cr!.checkerId);
  });

  it("refuses a name that is already on the platform, and turning down tells the applicant why", async () => {
    const email = "copycat@castings2.example.test";
    const uid = await signUp(email, "borrower");
    await readyToSend(email, BORROWER, "Precision Castings Pvt Ltd (synthetic)");
    await submitMySignup(uid);
    const rm = await ctxFor("rm@arranger.example.test");
    const [app] = await getDb().select().from(signupApplications).where(eq(signupApplications.userId, uid));
    expect((await getSignup(rm, app!.id)).similar.length).toBeGreaterThan(0);
    const cr = (await approveSignup(rm, { id: app!.id, reason: "Looks fine" })) as { changeRequestId: string };
    await expect(approveChangeRequest(await ctxFor("risk@arranger.example.test"), cr.changeRequestId, "ok")).rejects.toMatchObject({ code: "DUPLICATE" });
    await rejectChangeRequest(await ctxFor("risk@arranger.example.test"), cr.changeRequestId, "Same company already here");
    await rejectSignup(rm, { id: app!.id, reason: "Your company is already with us; ask its admin to invite you." });
    expect((await mySignup(uid))!.application.status).toBe("rejected");
    expect((await mails(email))[0]!.body).toContain("ask its admin to invite you");
    await restartMySignup(uid, "partner");
    expect((await mySignup(uid))!.application.profileType).toBe("partner");
  });
});

describe("when email cannot be sent", () => {
  it("a sign-up code that could not be sent does not use up the person's tries, and says so plainly", async () => {
    const broken = { name: "broken-live", send: async () => { throw new Error("The mail server refused the sign-in (535)"); } };
    setAdapters({ email: broken });
    try {
      for (let i = 0; i < 4; i++) {
        await expect(startSignup({ email: "mail.down@forge.example.test", ip: "198.51.100.77" })).rejects.toMatchObject({ code: "EMAIL_DOWN" });
      }
    } finally {
      const { resetEmailAdapter } = await import("@msme/core");
      resetEmailAdapter();
    }
    // Email works again: the person can still ask for a code.
    await expect(startSignup({ email: "mail.down@forge.example.test", ip: "198.51.100.77" })).resolves.toEqual({ ok: true });
  });

  it("an owner set-up link that could not be emailed is withdrawn, so the next deploy sends a new one", async () => {
    process.env.OWNER_EMAIL = "owner.retry@arranger.example.test";
    const sent: { to: string; text: string }[] = [];
    let fail = true;
    setAdapters({ email: { name: "flaky-live", send: async (m: { to: string; subject: string; text: string }) => { if (fail) throw new Error("535"); sent.push(m); } } });
    try {
      expect((await ensureOwnerInvitation(() => undefined)).status).toBe("email_failed");
      fail = false;
      expect((await ensureOwnerInvitation(() => undefined)).status).toBe("sent");
      expect(sent).toHaveLength(1);
      const token = sent[0]!.text.match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
      expect((await lookupInvitation(token)).state).toBe("valid");
    } finally {
      delete process.env.OWNER_EMAIL;
      const { resetEmailAdapter } = await import("@msme/core");
      resetEmailAdapter();
    }
  });
});

describe("staff invitations and owner set-up", () => {
  it("Send again replaces the link: the new one works, the old one stops", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const email = "resend@bank.example.test";
    const r = await inviteUser(admin, { orgId: await orgId("Demo Bank Ltd (synthetic)"), email, name: "Resend Person", roleKey: "lender_viewer" });
    const oldToken = (await mails(email))[0]!.body.match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
    await resendInvitation(admin, (r as { invitationId: string }).invitationId);
    const newToken = (await mails(email))[0]!.body.match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
    expect(newToken).not.toBe(oldToken);
    expect((await lookupInvitation(oldToken)).state).toBe("revoked");
    expect((await lookupInvitation(newToken)).state).toBe("valid");
    await acceptInvitation({ token: newToken, password: "Lender-Strong-Pass-33", headers: new Browser().headers() }).catch(() => undefined);
    expect((await lookupInvitation(newToken)).state).toBe("used");
  });

  it("emails the owner a single-use admin set-up link only when real email is configured", async () => {
    process.env.OWNER_EMAIL = "owner.person@arranger.example.test";
    expect((await ensureOwnerInvitation(() => undefined)).status).toBe("no_email");
    const sent: { to: string; text: string }[] = [];
    const live = { name: "fake-live", send: async (m: { to: string; subject: string; text: string }) => void sent.push(m) };
    setAdapters({ email: live });
    try {
      expect((await ensureOwnerInvitation(() => undefined)).status).toBe("sent");
      expect((await ensureOwnerInvitation(() => undefined)).status).toBe("invitation_open");
      expect(sent).toHaveLength(1);
      const token = sent[0]!.text.match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
      const inv = await lookupInvitation(token);
      expect(inv.invitation?.roleKey).toBe("platform_admin");
      await acceptInvitation({ token, password: "Owner-Strong-Pass-2026", headers: new Browser().headers() }).catch(() => undefined);
      expect((await ensureOwnerInvitation(() => undefined)).status).toBe("already_admin");
      const [i] = await getDb().select().from(invitations).where(and(eq(invitations.email, "owner.person@arranger.example.test")));
      expect(i!.acceptedAt).not.toBeNull();
    } finally {
      delete process.env.OWNER_EMAIL;
      const { resetEmailAdapter } = await import("@msme/core");
      resetEmailAdapter();
    }
  });
});
