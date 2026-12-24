/**
 * Tester for Compliance (docs/review/ROLE_REVIEW.md section 10): KYC and AML evidenced, consent
 * before data use and expiry after, complaints on time, controls tested by someone independent,
 * staff access to borrower data on the record. Uses the risk and compliance seat.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import * as core from "@msme/core";
import { borrowerOnboarding, checkPartner, clearException, complianceView, consentRegisterCsv, giveConsent, onboardPartner, raiseGrievance, recordControlTest, reviewScreening, runJob, savePerson, screenBorrower } from "@msme/core";
import { closeDb, consents, dataAccessEvents, exceptions, getDb, grievances, referralPartners, screenings } from "@msme/db";
import { A, CASTINGS, PLATFORM, ctxFor, gap, newOrg, newUser, orgId, refused, show } from "./_fixtures";
import type { RequestContext } from "@msme/core";

afterAll(() => closeDb());

let org = "";
let admin: RequestContext;

beforeAll(async () => {
  org = await newOrg("borrower", "Compliance Test Pressings");
  admin = await newUser(org, "borrower_admin", "Compliance Admin");
});

describe("Compliance: AML, consent, complaints and independent control testing", () => {
  it("a possible sanctions or PEP match is held for review, and only risk and compliance can decide it, with a note", async () => {
    await savePerson(admin, { fullName: "Mohan Minister (synthetic)", isDirector: true });
    const r = await screenBorrower(await ctxFor(A.risk), org);
    expect(r.potentialMatches).toBeGreaterThanOrEqual(1);
    const [hit] = await getDb().select().from(screenings).where(and(eq(screenings.orgId, org), eq(screenings.result, "potential_match")));
    await refused(reviewScreening(await ctxFor(A.head), { screeningId: hit!.id, decision: "cleared", note: "Common surname, cleared" }), "NO_PERMISSION");
    await reviewScreening(await ctxFor(A.risk), { screeningId: hit!.id, decision: "cleared", note: "Different date of birth from the list entry (synthetic)" });
    const [after] = await getDb().select().from(screenings).where(eq(screenings.id, hit!.id));
    expect(after!.reviewStatus).toBe("cleared");
  });

  it("an expired consent is marked expired by the daily job and appears so in the register", async () => {
    const c = (await giveConsent(admin, { purpose: "gst_pull", confirm: true })) as { id: string };
    await getDb().update(consents).set({ givenAt: new Date(Date.now() - 400 * 86_400_000), expiresAt: new Date(Date.now() - 86_400_000) }).where(eq(consents.id, c.id));
    await runJob("consents.expire");
    const [after] = await getDb().select().from(consents).where(eq(consents.id, c.id));
    expect(after!.status).toBe("expired");
    const csv = await consentRegisterCsv(await ctxFor(A.risk));
    expect(show(csv)).toContain("expired");
  });

  it("an overdue complaint escalates and raises an exception for risk and compliance", async () => {
    const g = await raiseGrievance(admin, { category: "data_privacy", description: "We want to know which lenders have our bank statements (synthetic)." });
    await getDb().update(grievances).set({ dueAt: new Date(Date.now() - 86_400_000) }).where(eq(grievances.id, g.id));
    await runJob("grievances.escalate");
    const [after] = await getDb().select().from(grievances).where(eq(grievances.id, g.id));
    expect(after!.status).toBe("escalated");
    const view = await complianceView(await ctxFor(A.risk));
    expect(show(view.grievances)).toContain(g.id);
  });

  it("a failed control test raises an open exception, which the auditor cannot clear", async () => {
    await recordControlTest(await ctxFor(A.risk), { controlCode: "MC-01", result: "fail", notes: "Sample of five configuration changes: one had no checker recorded (synthetic)" });
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.controlCode, "MC-01")).orderBy(desc(exceptions.raisedAt)).limit(1);
    expect(ex!.status).toBe("open");
    await refused(clearException(await ctxFor(A.auditor), { id: ex!.id, note: "Auditor trying to clear it" }), "NO_PERMISSION", "READ_ONLY");
  });

  it("whoever caused an exception cannot clear it (SPEC 5.5 rule 7): not the person who recorded a failed control test (fixed: DEF-4)", async () => {
    const tester = await newUser(await orgId(PLATFORM), "risk_compliance", "Control Tester");
    await recordControlTest(tester, { controlCode: "MFA-01", result: "fail", notes: "Step-up was not asked for on one export in the sample (synthetic)" });
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.controlCode, "MFA-01")).orderBy(desc(exceptions.raisedAt)).limit(1);
    expect(ex!.raisedBy).toBe(tester.principal.userId);
    await refused(clearException(tester, { id: ex!.id, note: "Clearing my own finding" }), "SOD");
  });

  it("a staff member opening a borrower's company and people records leaves a data access entry", async () => {
    const castings = await orgId(CASTINGS);
    const count = async () => (await getDb().select({ n: sql<number>`count(*)::int` }).from(dataAccessEvents).where(eq(dataAccessEvents.targetOrgId, castings)))[0]!.n;
    const before = await count();
    await borrowerOnboarding(await ctxFor(A.analyst), castings);
    expect(await count()).toBeGreaterThan(before);
  });

  gap("CMP-1", "a retention job deletes or anonymises data past its retention period or after consent ends", async () => {
    await expect(runJob("data.retention")).resolves.toBeDefined();
  });

  gap("CMP-2", "data-rights requests (access, correction, erasure) are registered with a time limit", async () => {
    const view = (await complianceView(await ctxFor(A.risk))) as Record<string, unknown>;
    expect(view.dataRequests).toBeDefined();
  });

  it("a referral partner is identity-checked and screened by risk and compliance before it can be paid", async () => {
    const pr = await onboardPartner(await ctxFor(A.admin), { newOrgName: "Compliance Partner CA (synthetic)", feeBps: 25 });
    const [row] = await getDb().select().from(referralPartners).where(eq(referralPartners.id, pr.id));
    expect(row!.kycStatus).toBe("pending");
    await refused(checkPartner(await ctxFor(A.head), { partnerId: pr.id, decision: "verified", note: "Credit head cannot record this" }), "NO_PERMISSION");
    await checkPartner(await ctxFor(A.risk), { partnerId: pr.id, decision: "verified", note: "Registration certificate and cancelled cheque seen; name screened clean" });
    const [after] = await getDb().select().from(referralPartners).where(eq(referralPartners.id, pr.id));
    expect(after!.kycStatus).toBe("verified");
    const listed = await onboardPartner(await ctxFor(A.admin), { newOrgName: "Minister Associates (synthetic)", feeBps: 25 });
    await refused(checkPartner(await ctxFor(A.risk), { partnerId: listed.id, decision: "verified", note: "Looks fine to me" }), "REASON_REQUIRED");
  });

  gap("CMP-6", "support can start a time-limited, read-only view-as with a reason, which the user is told about", () => {
    const c = core as Record<string, unknown>;
    expect(typeof (c.startViewAs ?? c.beginViewAs)).toBe("function");
  });
});
