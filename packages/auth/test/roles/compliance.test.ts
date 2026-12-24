/**
 * Tester for Compliance (docs/review/ROLE_REVIEW.md section 10): KYC and AML evidenced, consent
 * before data use and expiry after, complaints on time, controls tested by someone independent,
 * staff access to borrower data on the record. Uses the risk and compliance seat.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import { RETENTION_PLACEHOLDER, borrowerOnboarding, checkPartner, clearException, complianceView, consentRegisterCsv, endViewAs, giveConsent, onboardPartner, placeLegalHold, raiseDataRequest, raiseGrievance, recordControlTest, releaseLegalHold, reviewScreening, runJob, savePerson, screenBorrower, startViewAs, updateDataRequest, viewAsSnapshot } from "@msme/core";
import { closeDb, consents, dataAccessEvents, dataRequests, devOutbox, exceptions, getDb, grievances, leads, referralPartners, screenings } from "@msme/db";
import { A, CASTINGS, PLATFORM, ctxFor, newOrg, newUser, orgId, refused, show, userId } from "./_fixtures";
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

  it("the retention job removes old rejected leads' contact details, but not under a legal hold", async () => {
    const db = getDb();
    const old = new Date(Date.now() - 3 * 365 * 86_400_000);
    const lead = (code: string) => ({ code, companyName: `${code} Forgings (synthetic)`, contactName: "Retention Test Contact", contactEmail: "contact@retention.example.test", sector: "auto_components", turnoverBand: "10-50cr", requestedAmountPaise: 10_000_000n, source: "direct", status: "rejected", rejectedReason: "Outside the lending box", createdAt: old, updatedAt: old });
    const stamp = Date.now().toString(36).toUpperCase();
    const [gone] = await db.insert(leads).values(lead(`LD-RT${stamp}A`)).returning();
    const [kept] = await db.insert(leads).values(lead(`LD-RT${stamp}B`)).returning();
    const [fresh] = await db.insert(leads).values({ ...lead(`LD-RT${stamp}C`), createdAt: new Date(), updatedAt: new Date() }).returning();
    const risk = await ctxFor(A.risk);
    await refused(placeLegalHold(await ctxFor(A.rm), { entityType: "lead", entityId: kept!.id, reason: "RM cannot place a hold on records" }), "NO_PERMISSION");
    const hold = await placeLegalHold(risk, { entityType: "lead", entityId: kept!.id, reason: "The company has sent a legal notice about this lead (synthetic)" });
    await refused(placeLegalHold(risk, { entityType: "lead", entityId: kept!.id, reason: "A second hold on the same lead record" }), "ALREADY_HELD");
    const run = await runJob("data.retention");
    expect(run.status).toBe("succeeded");
    const read = async (id: string) => (await db.select().from(leads).where(eq(leads.id, id)))[0]!;
    expect(await read(gone!.id)).toMatchObject({ contactName: RETENTION_PLACEHOLDER, contactEmail: null, contactPhoneEnc: null });
    expect((await read(kept!.id)).contactEmail).toBe("contact@retention.example.test");
    expect((await read(fresh!.id)).contactEmail).toBe("contact@retention.example.test");
    // The person who placed the hold cannot release it alone.
    await refused(releaseLegalHold(risk, { holdId: hold.id, note: "Notice withdrawn by the company in writing" }), "SOD_VIOLATION");
    const counsel = await newUser(await orgId(PLATFORM), "legal_counsel", "Retention Counsel");
    await releaseLegalHold(counsel, { holdId: hold.id, note: "Notice withdrawn by the company in writing (synthetic)" });
    await runJob("data.retention");
    expect((await read(kept!.id)).contactName).toBe(RETENTION_PLACEHOLDER);
  });

  it("data-rights requests are registered with a time limit, answered in writing, and escalated when late", async () => {
    const owner = await ctxFor(A.owner);
    const req = await raiseDataRequest(owner, { kind: "correction", details: "Please correct the date of birth recorded for our director (synthetic)." });
    expect(req.ref).toMatch(/^DR-/);
    expect(req.dueAt.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    const view = await complianceView(await ctxFor(A.risk));
    expect(view.dataRequests.some(({ d }) => d.id === req.id)).toBe(true);
    const ack = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.owner)).orderBy(desc(devOutbox.createdAt)).limit(5);
    expect(show(ack)).toMatch(new RegExp(`${req.ref}[\\s\\S]*grievance redressal officer`, "i"));
    await refused(updateDataRequest(await ctxFor(A.rm), { requestId: req.id, status: "completed", response: "The RM cannot answer a data request" }), "NO_PERMISSION");
    await refused(updateDataRequest(await ctxFor(A.risk), { requestId: req.id, status: "completed", response: "Done" }), "REASON_REQUIRED");
    await updateDataRequest(await ctxFor(A.risk), { requestId: req.id, status: "completed", response: "We corrected the date of birth and checked it against the identity document you sent." });
    // A request past its time limit becomes an exception for compliance.
    const late = await raiseDataRequest(owner, { kind: "access", details: "Please send us the personal data you hold on our guarantor (synthetic)." });
    await getDb().update(dataRequests).set({ dueAt: new Date(Date.now() - 86_400_000) }).where(eq(dataRequests.id, late.id));
    await runJob("data.retention");
    const [ex] = await getDb().select().from(exceptions).where(and(eq(exceptions.code, "DATA_REQUEST_OVERDUE"), eq(exceptions.entityId, late.id)));
    expect(ex).toBeDefined();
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

  it("support can start a time-limited, read-only view-as with a reason, which the user is told about", async () => {
    const support = await ctxFor(A.support);
    const owner = await userId(A.owner);
    await refused(startViewAs(support, { targetUserId: owner, reason: "short" }), "");
    await refused(startViewAs(support, { targetUserId: await userId(A.rm), reason: "Checking the RM's task list for them" }), "NOT_ALLOWED");
    await refused(startViewAs(await ctxFor(A.rm), { targetUserId: owner, reason: "The RM wants to look at the borrower" }), "NO_PERMISSION");
    const g = await startViewAs(support, { targetUserId: owner, reason: "Owner cannot find the mandate letter (ticket 42, synthetic)" });
    expect(g.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60_000);
    const told = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.owner)).orderBy(desc(devOutbox.createdAt)).limit(3);
    expect(show(told)).toContain("read-only view of your account");
    const snap = await viewAsSnapshot(support, g.id);
    expect(snap.user?.email).toBe(A.owner);
    expect(snap.memberships.some((m) => m.orgName === CASTINGS)).toBe(true);
    const access = await getDb().select().from(dataAccessEvents).where(and(eq(dataAccessEvents.entityId, owner), eq(dataAccessEvents.actorUserId, support.principal.userId)));
    expect(access.length).toBeGreaterThan(0);
    // Another support person cannot use this grant, and once ended it is gone.
    const other = await newUser(await orgId(PLATFORM), "support", "Other Support");
    await refused(viewAsSnapshot(other, g.id), "EXPIRED");
    await endViewAs(support, g.id);
    await refused(viewAsSnapshot(support, g.id), "EXPIRED");
  });
});
