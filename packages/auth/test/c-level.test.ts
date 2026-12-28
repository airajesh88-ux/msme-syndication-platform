import { afterAll, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import { changeRequests, closeDb, devOutbox, getDb, invitations, lenders, memberships, referralPartners, signupApplications } from "@msme/db";
import {
  acceptPlatformTerms,
  approveChangeRequest,
  approveSignup,
  assignRole,
  cLevelOverview,
  getBorrowerOverview,
  giveConsent,
  getLenderExtras,
  getPartnerOverview,
  inviteUser,
  listBorrowers,
  listPartners,
  mySignup,
  proposeExecutive,
  saveMySignup,
  submitMySignup,
} from "@msme/core";
import { completeSignup, startSignup, stepUpWithTotp } from "../src";
import { ctxFor, orgId, userId } from "./helpers";
import { Browser, totp } from "./http";

afterAll(() => closeDb());

const PASSWORD = "Signup-Strong-Pass-42";
async function mails(to: string) {
  return getDb().select().from(devOutbox).where(eq(devOutbox.recipient, to)).orderBy(desc(devOutbox.createdAt));
}

/** A self sign-up, sent for review. */
async function submitted(email: string, profileType: "borrower" | "lender", orgName: string) {
  await startSignup({ email, ip: `192.0.2.${Math.floor(Math.random() * 250)}` });
  const code = (await mails(email))[0]!.body.match(/\b(\d{6})\b/)![1]!;
  await completeSignup({ email, code, name: "C Level Test", password: PASSWORD, profileType, orgName, headers: new Browser().headers() }).catch((e) => {
    if (e?.code) throw e;
  });
  const uid = await userId(email);
  const b = new Browser();
  expect((await b.call("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
  const en = await b.call("/two-factor/enable", { password: PASSWORD });
  expect((await stepUpWithTotp(b.headers(), totp(new URL(en.json.totpURI).searchParams.get("secret")!))).ok).toBe(true);
  const details = profileType === "borrower"
    ? { city: "Nashik", sector: "Engineering", turnoverBand: "₹5–25 crore", amountRupees: 15_000_000, purpose: "Machinery" }
    : { lenderType: "nbfc", city: "Mumbai", website: "" };
  await saveMySignup(uid, { orgName, contactName: "C Level Test", details });
  await acceptPlatformTerms({ userId: uid, version: (await mySignup(uid))!.terms.version });
  await submitMySignup(uid);
  const [app] = await getDb().select().from(signupApplications).where(eq(signupApplications.userId, uid));
  return app!;
}

const auditActions = async (entityId: string) =>
  ((await getDb().execute(sql`select action, after from audit_events where entity_id = ${entityId} order by seq`)).rows as { action: string; after: Record<string, unknown> | null }[]);

describe("C-level sole approval of sign-ups", () => {
  it("a C-level executive approves a borrower alone: it takes effect at once, is logged as a sole approval and risk is told", async () => {
    const app = await submitted("ceo.borrower@forge.example.test", "borrower", "Sole Approval Forgings (synthetic)");
    const r = await approveSignup(await ctxFor("ceo@arranger.example.test"), { id: app.id, reason: "Met the promoter; board approved" });
    expect(r.status).toBe("approved");
    expect(await getDb().select().from(changeRequests).where(sql`${changeRequests.payload}->>'applicationId' = ${app.id}`)).toHaveLength(0);
    const [m] = await getDb().select().from(memberships).where(eq(memberships.userId, app.userId));
    expect(m!.roleKey).toBe("borrower_admin");
    const audit = await auditActions(app.id);
    const sole = audit.find((a) => a.action === "signup.sole_approved");
    expect(sole?.after?.control).toMatch(/in place of maker and checker/);
    expect(sole?.after?.reason).toBe("Met the promoter; board approved");
    expect(audit.map((a) => a.action)).toContain("signup.approved");
    expect((await mails("risk@arranger.example.test")).some((x) => (x.subject ?? "").startsWith("Sole approval: Sole Approval Forgings"))).toBe(true);
    expect((await mails("ceo.borrower@forge.example.test"))[0]!.subject).toBe("Your profile is approved");
  });

  it("needs a fresh second factor", async () => {
    const app = await submitted("ceo.stepup@forge.example.test", "borrower", "Step Up Castings (synthetic)");
    await expect(approveSignup(await ctxFor("ceo@arranger.example.test", { mfa: false }), { id: app.id, reason: "Looks right to me" })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    const [after] = await getDb().select().from(signupApplications).where(eq(signupApplications.id, app.id));
    expect(after!.status).toBe("submitted");
  });

  it("settles a lender sign-up already waiting for a second check, closing that check", async () => {
    const app = await submitted("ceo.lender@newnbfc.example.test", "lender", "Sole Approval NBFC (synthetic)");
    const first = await approveSignup(await ctxFor("rm@arranger.example.test"), { id: app.id, reason: "Spoke to their treasury head" });
    expect(first.status).toBe("approval_pending");
    const crId = (first as { changeRequestId: string }).changeRequestId;
    const r = await approveSignup(await ctxFor("ceo@arranger.example.test"), { id: app.id, reason: "Known NBFC, approving now" });
    expect(r.status).toBe("approved");
    const [cr] = await getDb().select().from(changeRequests).where(eq(changeRequests.id, crId));
    expect(cr!.status).toBe("cancelled");
    const [after] = await getDb().select().from(signupApplications).where(eq(signupApplications.id, app.id));
    expect(after!.status).toBe("approved");
    expect(await getDb().select().from(lenders).where(eq(lenders.orgId, after!.orgId!))).toHaveLength(1);
  });

  it("a C-level executive may also check a waiting sign-up request, but no other kind of change", async () => {
    const app = await submitted("ceo.checker@forge.example.test", "borrower", "Checker Gears (synthetic)");
    const first = await approveSignup(await ctxFor("rm@arranger.example.test"), { id: app.id, reason: "Visited the factory" });
    await approveChangeRequest(await ctxFor("ceo@arranger.example.test"), (first as { changeRequestId: string }).changeRequestId, "Agreed");
    const [after] = await getDb().select().from(signupApplications).where(eq(signupApplications.id, app.id));
    expect(after!.status).toBe("approved");
    // A role change is still checked only by a platform admin or risk and compliance.
    const admin = await ctxFor("admin@arranger.example.test");
    const role = await assignRole(admin, { userId: await userId("support@arranger.example.test"), orgId: await orgId("Arranger Platform (demo)"), roleKey: "risk_compliance", reason: "Cover during leave" });
    await expect(approveChangeRequest(await ctxFor("ceo@arranger.example.test"), (role as { changeRequestId: string }).changeRequestId, "ok")).rejects.toMatchObject({ code: "NO_PERMISSION" });
  });

  it("anyone else still needs a second person", async () => {
    const app = await submitted("ceo.other@forge.example.test", "borrower", "Second Check Pumps (synthetic)");
    const r = await approveSignup(await ctxFor("admin@arranger.example.test"), { id: app.id, reason: "Matches MCA records" });
    expect(r.status).toBe("approval_pending");
  });
});

describe("creating a C-level account", () => {
  it("is refused on the ordinary invite and role screens", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const platform = await orgId("Arranger Platform (demo)");
    await expect(inviteUser(admin, { orgId: platform, email: "x.ceo@arranger.example.test", name: "X CEO", roleKey: "c_level_executive" })).rejects.toMatchObject({ code: "BAD_ROLE" });
    await expect(assignRole(admin, { userId: await userId("rm@arranger.example.test"), orgId: platform, roleKey: "c_level_executive", reason: "Promotion" })).rejects.toMatchObject({ code: "BAD_ROLE" });
  });

  it("once a C-level executive exists, only a C-level executive may propose another, and a second person approves", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    await expect(proposeExecutive(admin, { email: "new.cfo@arranger.example.test", name: "New CFO", title: "CFO", reason: "Board appointment" })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    const ceo = await ctxFor("ceo@arranger.example.test");
    await expect(proposeExecutive(ceo, { email: "ceo@arranger.example.test", name: "Me", title: "CEO", reason: "Myself again" })).rejects.toMatchObject({ code: "SOD" });
    const r = await proposeExecutive(ceo, { email: "new.cfo@arranger.example.test", name: "New CFO", title: "CFO", reason: "Board appointment" });
    expect(r.kind).toBe("invitation");
    await expect(proposeExecutive(ceo, { email: "new.cfo@arranger.example.test", name: "New CFO", title: "CFO", reason: "Again" })).rejects.toMatchObject({ code: "DUPLICATE" });
    // The C-level executive cannot be the checker of an appointment.
    await expect(approveChangeRequest(ceo, r.changeRequestId, "ok")).rejects.toThrow();
    await approveChangeRequest(admin, r.changeRequestId, "Board minutes seen");
    const [inv] = await getDb().select().from(invitations).where(eq(invitations.email, "new.cfo@arranger.example.test"));
    expect(inv!.roleKey).toBe("c_level_executive");
    expect((await mails("new.cfo@arranger.example.test"))[0]!.body).toContain("/invite/");
    const o = await cLevelOverview(ceo);
    expect(o.holders.some((h) => h.email === "ceo@arranger.example.test")).toBe(true);
    expect(o.openInvites.some((i) => i.email === "new.cfo@arranger.example.test")).toBe(true);
  });

  it("gives the role to an existing account after approval", async () => {
    const ceo = await ctxFor("ceo@arranger.example.test");
    // An account with no access yet (a sign-up still waiting for review).
    const r = await proposeExecutive(ceo, { email: "ceo.other@forge.example.test", name: "C Level Test", title: "COO", reason: "Appointed COO" });
    expect(r.kind).toBe("existing_account");
    await approveChangeRequest(await ctxFor("risk@arranger.example.test"), r.changeRequestId, "Checked");
    const p = await ctxFor("ceo.other@forge.example.test");
    expect(p.principal.memberships.some((m) => m.roleKey === "c_level_executive")).toBe(true);
  });

  it("while nobody holds the role, a platform admin may propose the first one", async () => {
    const db = getDb();
    const holders = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.roleKey, "c_level_executive"), eq(memberships.status, "active")));
    await db.update(memberships).set({ status: "revoked" }).where(eq(memberships.roleKey, "c_level_executive"));
    try {
      const admin = await ctxFor("admin@arranger.example.test");
      expect((await cLevelOverview(admin)).bootstrap).toBe(true);
      const r = await proposeExecutive(admin, { email: "first.ceo@arranger.example.test", name: "First CEO", title: "CEO", reason: "Founder" });
      const [cr] = await db.select().from(changeRequests).where(eq(changeRequests.id, r.changeRequestId));
      expect(cr!.makerReason).toMatch(/first C-level account/);
      await expect(approveChangeRequest(admin, r.changeRequestId, "self check")).rejects.toThrow();
    } finally {
      for (const h of holders) await db.update(memberships).set({ status: "active" }).where(eq(memberships.id, h.id));
    }
  });
});

describe("lender, borrower and partner pages", () => {
  it("a borrower page shows its details, contacts and agreements, and the visit is logged", async () => {
    const rm = await ctxFor("rm@arranger.example.test");
    const list = await listBorrowers(rm);
    const castings = list.find((b) => b.name === "Precision Castings Pvt Ltd (synthetic)")!;
    const c = await getBorrowerOverview(rm, castings.id);
    expect(c.contacts.map((x) => x.email)).toEqual(expect.arrayContaining(["owner@castings.example.test", "accounts@castings.example.test"]));
    const logged = await getDb().execute(sql`select count(*)::int n from data_access_events where target_org_id = ${castings.id} and purpose = 'borrower overview page'`);
    expect((logged.rows[0] as { n: number }).n).toBeGreaterThan(0);

    // The company approved by the C-level executive above gives a consent; it shows as an agreement with its text.
    const forgings = list.find((b) => b.name === "Sole Approval Forgings (synthetic)")!;
    await giveConsent(await ctxFor("ceo.borrower@forge.example.test"), { purpose: "gst_pull", confirm: true });
    const b = await getBorrowerOverview(await ctxFor("ceo@arranger.example.test"), forgings.id);
    const consent = b.agreements.find((a) => a.kind === "Consent");
    expect(consent?.body).toMatch(/GST returns/);
    expect(consent?.status).toBe("active");
    expect(b.signup?.contactName).toBe("C Level Test");
    expect(b.contacts.some((x) => x.email === "ceo.borrower@forge.example.test" && x.role === "Borrower admin")).toBe(true);
    expect(b.leads.some((l) => l.companyName === "Sole Approval Forgings (synthetic)")).toBe(true);
    expect(JSON.stringify(b.profile ?? {})).not.toMatch(/panEnc|panHash/);
  });

  it("a lender page lists its people and every agreement", async () => {
    const [l] = await getDb().select().from(lenders).where(eq(lenders.orgId, await orgId("Demo Bank Ltd (synthetic)")));
    const x = await getLenderExtras(await ctxFor("ceo@arranger.example.test"), l!.id);
    expect(x.contacts.map((c) => c.email)).toEqual(expect.arrayContaining(["lender.admin@bank.example.test", "lender.credit@bank.example.test"]));
    expect(x.agreements.some((a) => a.kind === "Fee and non-circumvention agreement")).toBe(true);
  });

  it("a partner page shows its agreement and contacts to viewers, and to nobody outside the platform", async () => {
    const [p] = await getDb().select().from(referralPartners).where(eq(referralPartners.orgId, await orgId("Demo CA Associates (synthetic)")));
    const ceo = await ctxFor("ceo@arranger.example.test");
    expect((await listPartners(ceo)).rows.length).toBeGreaterThan(0);
    const o = await getPartnerOverview(ceo, p!.id);
    expect(o.agreements[0]!.kind).toBe("Referral agreement");
    expect(o.agreements[0]!.body).toContain("REFERRAL");
    expect(o.contacts.map((c) => c.email)).toContain("partner@ca.example.test");
    await expect(getPartnerOverview(await ctxFor("partner@ca.example.test"), p!.id)).rejects.toMatchObject({ code: "NO_PERMISSION" });
    await expect(getBorrowerOverview(await ctxFor("lender.admin@bank.example.test"), await orgId("Shakti Textiles (synthetic)"))).rejects.toMatchObject({ code: "NO_PERMISSION" });
  });
});
