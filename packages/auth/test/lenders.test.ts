import { afterAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { AuthzError } from "@msme/authz";
import {
  addSignatory,
  approveChangeRequest,
  cancelChangeRequest,
  createDeal,
  getLender,
  grantDealRoom,
  issueLenderAgreement,
  lenderPortal,
  listLenders,
  loadPrincipal,
  onboardLender,
  PROFILE_TEMPLATE,
  proposeProfile,
  rejectChangeRequest,
  runLenderKyb,
  runSignatoryKyc,
  saveLenderEntity,
  setLenderStatus,
  signLenderAgreement,
  type RequestContext,
} from "@msme/core";
import { authUser, closeDb, dealRoomGrants, getDb, lenderAgreements, lenderProfileVersions, lenders, memberships, withTenant } from "@msme/db";
import { ctxFor, dbError, orgId, userId } from "./helpers";

afterAll(() => closeDb());

const SL = "structuring@arranger.example.test";
const RISK = "risk@arranger.example.test";
const RM = "rm@arranger.example.test";
const BANK = "lender.admin@bank.example.test";
const BANK_CREDIT = "lender.credit@bank.example.test";
const NBFC = "lender.admin@nbfc.example.test";

async function lenderRow(org: string) {
  const [l] = await getDb().select().from(lenders).where(eq(lenders.orgId, await orgId(org)));
  return l!;
}
async function anyDeal() {
  const rm = await ctxFor(RM);
  const d = await createDeal(rm, { name: `Lender gate deal ${Date.now()}`, borrowerOrgId: await orgId("Precision Castings Pvt Ltd (synthetic)"), amountRupees: 50_000_000, loanType: "Term loan" });
  return d.id as string;
}
const expectDenied = async (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(AuthzError);
const expectCode = async (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

describe("lender onboarding (M6)", () => {
  it("staff onboard a lender; the lender adds its details and signatories; checks gate the agreement; a signatory signs", async () => {
    const sl = await ctxFor(SL);
    const lender = await onboardLender(sl, { newOrgName: `Test Lender ${Date.now()} (synthetic)`, lenderType: "aif" });
    expect(lender.status).toBe("pending_kyc");
    expect(lender.code).toMatch(/^LN-/);
    // A fresh admin user for the new lender (other test files use the seeded users).
    const email = `admin-${Date.now()}@newlender.example.test`;
    const [u] = await getDb().insert(authUser).values({ id: crypto.randomUUID(), name: "New Lender Admin", email }).returning();
    await getDb().insert(memberships).values({ userId: u!.id, orgId: lender.orgId, roleKey: "lender_admin" });
    const p = await loadPrincipal({ userId: u!.id, activeOrgId: lender.orgId, mfaVerifiedAt: new Date() });
    const admin: RequestContext = { principal: p!, meta: { requestId: "test", ip: "127.0.0.1" } };

    await expectCode(runLenderKyb(sl, lender.id), "INCOMPLETE");
    await saveLenderEntity(admin, { legalName: "Test Lender Fund (synthetic)", regulatorRef: "SEBI-AIF-SYN-9", pan: "AAACT9009Q", registeredAddress: "Synthetic, Mumbai" });
    expect((await runLenderKyb(sl, lender.id)).status).toBe("verified");
    await expectCode(issueLenderAgreement(sl, lender.id), "NO_SIGNATORY");
    const s = await addSignatory(admin, { fullName: "Asha Signatory", designation: "Fund manager", email: "someone-else@lender.example.test", pan: "AAAPA9009K" });
    await expectCode(addSignatory(admin, { fullName: "Asha Again", designation: "Fund manager", email: "someone-else@lender.example.test", pan: "AAAPA9009K" }), "DUPLICATE");
    await runSignatoryKyc(sl, s.id);
    const agreement = await issueLenderAgreement(sl, lender.id);
    expect((await lenderRow((await getDb().execute<{ name: string }>(sql`select name from organizations where id = ${lender.orgId}`)).rows[0]!.name)).status).toBe("pending_agreement");

    // The admin is not a listed signatory, so it cannot sign.
    await expectCode(signLenderAgreement(admin, { agreementId: agreement.id, fullName: "New Lender Admin", confirm: true }), "NOT_SIGNATORY");
    // Listing the admin as a signatory is not enough until the identity check passes.
    const me = await addSignatory(admin, { fullName: "New Lender Admin", designation: "Director", email, pan: "AAAPN9009K" });
    await expectCode(signLenderAgreement(admin, { agreementId: agreement.id, fullName: "New Lender Admin", confirm: true }), "SIGNATORY_NOT_VERIFIED");
    await runSignatoryKyc(sl, me.id);
    // A lender user may not mark itself active or change its own fee in the database.
    const msg = await dbError(withTenant({ userId: u!.id, orgId: lender.orgId, platform: false }, (tx) => tx.update(lenders).set({ feeBps: 0 }).where(eq(lenders.id, lender.id))));
    expect(msg).toMatch(/cannot change its own/);
    await signLenderAgreement(admin, { agreementId: agreement.id, fullName: "New Lender Admin", confirm: true });
    const [after] = await getDb().select().from(lenders).where(eq(lenders.id, lender.id));
    expect(after!.status).toBe("active");
    const [signed] = await getDb().select().from(lenderAgreements).where(eq(lenderAgreements.id, agreement.id));
    expect(signed!.status).toBe("signed");
    expect(signed!.signatoryId).toBe(me.id);
  });

  it("an agreement whose text was changed after it was issued cannot be signed", async () => {
    const sl = await ctxFor(SL);
    const nbfc = await lenderRow("Demo NBFC Finance (synthetic)");
    const [a] = await getDb().select().from(lenderAgreements).where(and(eq(lenderAgreements.lenderId, nbfc.id), eq(lenderAgreements.status, "sent")));
    await getDb().update(lenderAgreements).set({ body: `${a!.body}\n9. Extra clause.` }).where(eq(lenderAgreements.id, a!.id));
    await expectCode(signLenderAgreement(await ctxFor(NBFC), { agreementId: a!.id, fullName: "Neha NBFC", confirm: true }), "TAMPERED");
    // Staff reissue a clean version; the tampered one is superseded.
    const fresh = await issueLenderAgreement(sl, nbfc.id);
    expect(fresh.docVersion).toBe(a!.docVersion + 1);
    const [old] = await getDb().select().from(lenderAgreements).where(eq(lenderAgreements.id, a!.id));
    expect(old!.status).toBe("superseded");
  });

  it("a lender without a signed agreement cannot see any deal, even with a grant; signing opens it and suspension closes it", async () => {
    const sl = await ctxFor(SL);
    const dealId = await anyDeal();
    const nbfcOrg = await orgId("Demo NBFC Finance (synthetic)");
    // Staff cannot grant a deal to a lender that has not signed.
    await expectCode(grantDealRoom(sl, { dealId, lenderOrgId: nbfcOrg }), "LENDER_NOT_ACTIVE");
    // Even a grant written straight into the database shows nothing while the agreement is unsigned.
    await getDb().insert(dealRoomGrants).values({ dealId, lenderOrgId: nbfcOrg, expiresAt: new Date(Date.now() + 86_400_000) });
    const nbfc = await ctxFor(NBFC);
    expect((await lenderPortal(nbfc))!.visibleDeals.map((d) => d.id)).not.toContain(dealId);
    const raw = await withTenant({ userId: await userId(NBFC), orgId: nbfcOrg, platform: false }, (tx) => tx.execute(sql`select count(*)::int as n from deals`));
    expect((raw.rows[0] as { n: number }).n).toBe(0);

    const nbfcLender = await lenderRow("Demo NBFC Finance (synthetic)");
    const [a] = await getDb().select().from(lenderAgreements).where(and(eq(lenderAgreements.lenderId, nbfcLender.id), eq(lenderAgreements.status, "sent")));
    await signLenderAgreement(nbfc, { agreementId: a!.id, fullName: "Neha NBFC", confirm: true });
    expect((await lenderPortal(nbfc))!.visibleDeals.map((d) => d.id)).toContain(dealId);

    await setLenderStatus(sl, nbfcLender.id, "suspended", "Testing suspension hides deals");
    expect((await lenderPortal(nbfc))!.visibleDeals.map((d) => d.id)).not.toContain(dealId);
    await setLenderStatus(sl, nbfcLender.id, "active", "Testing reactivation");
    expect((await lenderPortal(nbfc))!.visibleDeals.map((d) => d.id)).toContain(dealId);
  });

  it("an active lender sees only deals with a live grant; an expired grant shows nothing", async () => {
    const sl = await ctxFor(SL);
    const bankOrg = await orgId("Demo Bank Ltd (synthetic)");
    const granted = await anyDeal();
    const notGranted = await anyDeal();
    const g = await grantDealRoom(sl, { dealId: granted, lenderOrgId: bankOrg, days: 7 });
    const bank = await ctxFor(BANK_CREDIT);
    const seen = (await lenderPortal(bank))!.visibleDeals.map((d) => d.id);
    expect(seen).toContain(granted);
    expect(seen).not.toContain(notGranted);
    await getDb().update(dealRoomGrants).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(dealRoomGrants.id, g.id));
    expect((await lenderPortal(bank))!.visibleDeals.map((d) => d.id)).not.toContain(granted);
    // Only staff with deal room rights can grant.
    await expectDenied(grantDealRoom(await ctxFor(RM), { dealId: granted, lenderOrgId: bankOrg }));
  });

  it("a lender sees only its own lender record and signatories", async () => {
    const bank = await ctxFor(BANK);
    const rows = await withTenant({ userId: await userId(BANK), orgId: await orgId("Demo Bank Ltd (synthetic)"), platform: false }, (tx) => tx.select().from(lenders));
    expect(rows.map((r) => r.code)).toEqual(["LN-BANK1"]);
    expect((await lenderPortal(bank))!.lender.code).toBe("LN-BANK1");
    await expectDenied(listLenders(bank));
    expect((await listLenders(await ctxFor(RM))).rows.length).toBeGreaterThanOrEqual(2);
  });
});

describe("lender requirement profiles (M6)", () => {
  const bankOrgName = "Demo Bank Ltd (synthetic)";

  it("a change creates a new version that applies only after a platform checker approves it", async () => {
    const bank = await ctxFor(BANK);
    const sl = await ctxFor(SL);
    const l = await lenderRow(bankOrgName);
    const before = (await getLender(sl, l.id)).active!;
    const changed = structuredClone(PROFILE_TEMPLATE);
    changed.hardLimits.minDscr = 1.4;
    changed.hardLimits.excludedSectors = ["Chemicals"];
    const v = await proposeProfile(bank, { profile: changed, changeNote: "Tighter cover after board review" });
    expect(v.status).toBe("pending");
    expect(v.versionNo).toBe(before.versionNo + 1);
    await expectCode(proposeProfile(bank, { profile: changed, changeNote: "Second try" }), "PENDING_EXISTS");

    const view = await getLender(sl, l.id);
    expect(view.pendingDiff.map((d) => d.path).sort()).toEqual(["hardLimits.excludedSectors", "hardLimits.minDscr"]);
    expect(view.active!.id).toBe(before.id);

    // The lender cannot approve its own change, in the service or in the database.
    await expectDenied(approveChangeRequest(bank, v.changeRequestId ?? (await getDb().select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, v.id)))[0]!.changeRequestId!, "self"));
    const self = await dbError(withTenant({ userId: await userId(BANK), orgId: l.orgId, platform: false }, (tx) => tx.update(lenderProfileVersions).set({ status: "active" }).where(eq(lenderProfileVersions.id, v.id))));
    expect(self).toMatch(/only a platform checker/);

    const [row] = await getDb().select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, v.id));
    await approveChangeRequest(sl, row!.changeRequestId!, "Checked against the board note");
    const now = await getLender(sl, l.id);
    expect(now.active!.versionNo).toBe(v.versionNo);
    expect((now.active!.profile as typeof PROFILE_TEMPLATE).hardLimits.minDscr).toBe(1.4);
    const [old] = await getDb().select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, before.id));
    expect(old!.status).toBe("superseded");
    expect((old!.profile as typeof PROFILE_TEMPLATE).hardLimits.minDscr).toBe(before.profile && (before.profile as typeof PROFILE_TEMPLATE).hardLimits.minDscr);
    // Versions are never edited.
    const edit = await dbError(getDb().update(lenderProfileVersions).set({ profile: PROFILE_TEMPLATE }).where(eq(lenderProfileVersions.id, v.id)));
    expect(edit).toMatch(/cannot be edited/);
  });

  it("a rejected or withdrawn change leaves the active version in place", async () => {
    const bank = await ctxFor(BANK);
    const l = await lenderRow(bankOrgName);
    const sl = await ctxFor(SL);
    const activeBefore = (await getLender(sl, l.id)).active!;
    const p1 = structuredClone(activeBefore.profile as typeof PROFILE_TEMPLATE);
    p1.pricing.rateMinBps = 800;
    const v1 = await proposeProfile(bank, { profile: p1, changeNote: "Lower floor rate" });
    const [r1] = await getDb().select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, v1.id));
    await rejectChangeRequest(await ctxFor(RISK), r1!.changeRequestId!, "Below the policy floor for this lender type");
    const [rej] = await getDb().select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, v1.id));
    expect(rej!.status).toBe("rejected");

    const v2 = await proposeProfile(bank, { profile: p1, changeNote: "Lower floor rate, again" });
    const [r2] = await getDb().select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, v2.id));
    await cancelChangeRequest(bank, r2!.changeRequestId!);
    const [wd] = await getDb().select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, v2.id));
    expect(wd!.status).toBe("withdrawn");
    expect((await getLender(sl, l.id)).active!.id).toBe(activeBefore.id);
  });

  it("profiles are validated, and only the lender's admin may propose", async () => {
    const bank = await ctxFor(BANK);
    const bad = structuredClone(PROFILE_TEMPLATE);
    bad.hardLimits.ticketMinPaise = "900000000000";
    await expect(proposeProfile(bank, { profile: bad, changeNote: "Wrong way round" })).rejects.toThrow(/largest ticket/);
    const clash = structuredClone(PROFILE_TEMPLATE);
    clash.hardLimits.excludedSectors = ["Textiles"];
    await expect(proposeProfile(bank, { profile: clash, changeNote: "Clash" })).rejects.toThrow(/both accepted and excluded/);
    await expectDenied(proposeProfile(await ctxFor(BANK_CREDIT), { profile: PROFILE_TEMPLATE, changeNote: "Not my job" }));
  });
});
