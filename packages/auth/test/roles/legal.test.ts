/**
 * Tester for Legal (docs/review/ROLE_REVIEW.md section 9): signed records that hold up, documents
 * that cannot change after signature, non-circumvention evidence, legal holds and terms. No legal
 * counsel role exists (X-1); the tester works through the services and the database directly.
 */
import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as core from "@msme/core";
import { acceptPartnerAgreement, acceptPlatformTerms, lenderDealRoom, lenderOpportunities, nonCircumventionReport, onboardPartner, placeLegalHold, sendMandateLetter, signMandateLetter, signNda, tenantOf, termsStatus } from "@msme/core";
import { auditEvents, closeDb, commitments, dealLenders, getDb, legalHolds, lenderAgreements, lenders, mandateLetters, referralAgreements, SYSTEM_CONTEXT, termSheets, withTenant } from "@msme/db";
import { A, CASTINGS, PLATFORM, createDealFor, ctxFor, demoDeal, forceState, gap, newUser, orgId, refused, show } from "./_fixtures";
/** Runs a write that may be refused; the test then reads the row to see whether it changed. */
const attempt = (p: Promise<unknown>) => p.catch(() => undefined);

afterAll(() => closeDb());

let acceptedDeal: { id: string } = { id: "" };

async function signedLetter() {
  const d = await createDealFor(A.rm, CASTINGS, "Legal mandate");
  await forceState(d.id, "qualified");
  const letter = await sendMandateLetter(await ctxFor(A.rm), d.id);
  await signMandateLetter(await ctxFor(A.owner), { letterId: letter.id, fullName: "Owner Signatory", confirm: true });
  return letter.id;
}

describe("Legal: signatures, immutability and the record", () => {
  it("a signed mandate letter records who signed, when, from where, how, and the text's fingerprint", async () => {
    const id = await signedLetter();
    const [l] = await getDb().select().from(mandateLetters).where(eq(mandateLetters.id, id));
    expect(l).toMatchObject({ status: "signed", signedName: "Owner Signatory" });
    expect(l!.signedAt).toBeTruthy();
    expect(l!.signedIp).toBeTruthy();
    expect(l!.signMethod).toBeTruthy();
    expect(l!.sha256).toMatch(/^[0-9a-f]{64}$/);
    const ev = await getDb().select().from(auditEvents).where(and(eq(auditEvents.entityId, id)));
    expect(show(ev)).toContain("signed");
  });

  it("a letter cannot be signed twice", async () => {
    const id = await signedLetter();
    await refused(signMandateLetter(await ctxFor(A.owner), { letterId: id, fullName: "Owner Signatory", confirm: true }), "ALREADY_SIGNED", "CLOSED", "NOT_PENDING");
  });

  it("the NDA a lender signs records its name, time and the teaser's fingerprint; the borrower cannot edit the term sheet it accepted", async () => {
    acceptedDeal = await demoDeal("Legal NDA and term sheet", { amountRupees: 20_000_000, toRoom: true, toClosing: true });
    const [dl] = await getDb().select().from(dealLenders).where(eq(dealLenders.dealId, acceptedDeal.id));
    expect(dl!.ndaSignedName).toBeTruthy();
    expect(dl!.ndaSha256).toMatch(/^[0-9a-f]{64}$/);
    const [ts] = await getDb().select().from(termSheets).where(eq(termSheets.dealId, acceptedDeal.id));
    expect(ts!.status).toBe("accepted");
    await attempt(withTenant(tenantOf(await ctxFor(A.owner)), (tx) => tx.update(termSheets).set({ body: "Changed after acceptance" }).where(eq(termSheets.id, ts!.id))));
    const [after] = await getDb().select().from(termSheets).where(eq(termSheets.id, ts!.id));
    expect(after!.body).toBe(ts!.body);
  }, 180_000);

  it("an accepted term sheet cannot be edited by platform staff either (fixed: DEF-3)", async () => {
    const [ts] = await getDb().select().from(termSheets).where(eq(termSheets.dealId, acceptedDeal.id));
    await attempt(withTenant(tenantOf(await ctxFor(A.structuring)), (tx) => tx.update(termSheets).set({ body: "Changed after acceptance" }).where(eq(termSheets.id, ts!.id))));
    const [after] = await getDb().select().from(termSheets).where(eq(termSheets.id, ts!.id));
    expect(after!.body).toBe(ts!.body);
  });

  it("a lender that has not signed its agreement sees no deal at all", async () => {
    const [ag] = await getDb().select().from(lenderAgreements).where(eq(lenderAgreements.status, "issued")).limit(1);
    if (ag) {
      const opps = await lenderOpportunities(await ctxFor(A.nbfcAdmin)).catch(() => []);
      expect(opps.every((o) => o.deal === null)).toBe(true);
    }
  });

  it("a signed mandate letter cannot be altered in the database after signature (fixed: DEF-3)", async () => {
    const id = await signedLetter();
    await attempt(withTenant(tenantOf(await ctxFor(A.rm)), (tx) => tx.update(mandateLetters).set({ signedName: "Someone Else" }).where(eq(mandateLetters.id, id))));
    const [after] = await getDb().select().from(mandateLetters).where(eq(mandateLetters.id, id));
    expect(after!.signedName).toBe("Owner Signatory");
  });

  it("an accepted referral agreement cannot be altered in the database after acceptance (fixed: DEF-3)", async () => {
    const pr = await onboardPartner(await ctxFor(A.admin), { newOrgName: "Legal Test CA (synthetic)", feeBps: 25 });
    const user = await newUser(pr.orgId, "partner_user", "Legal Partner");
    const [ag] = await getDb().select().from(referralAgreements).where(eq(referralAgreements.partnerId, pr.id));
    await acceptPartnerAgreement(user, { agreementId: ag!.id, fullName: "Legal Partner", confirm: true });
    await attempt(withTenant(tenantOf(await ctxFor(A.admin)), (tx) => tx.update(referralAgreements).set({ feeBps: 500 }).where(eq(referralAgreements.id, ag!.id))));
    const [after] = await getDb().select().from(referralAgreements).where(eq(referralAgreements.id, ag!.id));
    expect(after!.feeBps).toBe(25);
  });

  it("a signed lender agreement cannot be altered in the database after signature (fixed: DEF-3)", async () => {
    const [ag] = await getDb().select().from(lenderAgreements).where(eq(lenderAgreements.status, "signed")).limit(1);
    expect(ag).toBeDefined();
    await attempt(withTenant(tenantOf(await ctxFor(A.structuring)), (tx) => tx.update(lenderAgreements).set({ feeBps: 1 }).where(eq(lenderAgreements.id, ag!.id))));
    const [after] = await getDb().select().from(lenderAgreements).where(eq(lenderAgreements.id, ag!.id));
    expect(after!.feeBps).toBe(ag!.feeBps);
  });

  gap("LEG-1", "signatures use a real e-sign method (Aadhaar e-sign or DSC), not the test signature", async () => {
    const id = await signedLetter();
    const [l] = await getDb().select().from(mandateLetters).where(eq(mandateLetters.id, id));
    expect(l!.signMethod).not.toMatch(/mock|test/);
  });

  it("legal counsel places a legal hold on a deal's records and can change nothing else", async () => {
    const counsel = await newUser(await orgId(PLATFORM), "legal_counsel", "Hold Counsel");
    const d = await createDealFor(A.rm, CASTINGS, "Legal hold");
    const hold = await placeLegalHold(counsel, { entityType: "deal", entityId: d.id, reason: "Dispute with the borrower over the arrangement fee (synthetic)" });
    const [row] = await getDb().select().from(legalHolds).where(eq(legalHolds.id, hold.id));
    expect(row!.releasedAt).toBeNull();
    const [ev] = await getDb().select().from(auditEvents).where(and(eq(auditEvents.action, "legal_hold.placed"), eq(auditEvents.entityId, d.id)));
    expect(ev).toBeDefined();
    await refused(sendMandateLetter(counsel, d.id), "NO_PERMISSION");
  });

  it("a non-circumvention report ties a lender's access (NDA, views, downloads) to a borrower for the protection period", async () => {
    const d = await demoDeal("Legal non-circumvention deal", { amountRupees: 20_000_000, toRoom: true });
    const [bank] = await getDb().select().from(lenders).where(eq(lenders.code, "LN-BANK1"));
    const [dl] = await getDb().select().from(dealLenders).where(and(eq(dealLenders.dealId, d.id), eq(dealLenders.lenderId, bank!.id)));
    await signNda(await ctxFor(A.bankAdmin), { dealLenderId: dl!.id, fullName: "Leela Lender", confirm: true });
    await lenderDealRoom(await ctxFor(A.bankCredit), d.id);
    const counsel = await newUser(await orgId(PLATFORM), "legal_counsel", "Circumvention Counsel");
    const r = await nonCircumventionReport(counsel, await orgId(CASTINGS));
    const e = r.entries.find((x) => x.dealCode === d.code && x.lender.startsWith("Demo Bank"))!;
    expect(e).toBeDefined();
    expect(e.ndaSignedName).toBe("Leela Lender");
    expect(e.roomOpens).toBeGreaterThan(0);
    const expected = new Date(e.lastAccess!);
    expected.setUTCMonth(expected.getUTCMonth() + r.months);
    expect(e.protectedUntil).toBe(expected.toISOString());
    await refused(nonCircumventionReport(await ctxFor(A.owner), await orgId(CASTINGS)), "NO_PERMISSION", "WRONG_ORG_TYPE");
  }, 180_000);

  it("every user accepts the platform terms and privacy notice at first sign-in, and the version is recorded", async () => {
    const someone = await newUser(await orgId(CASTINGS), "borrower_finance", "Terms Reader");
    const uid = someone.principal.userId;
    const before = await termsStatus(uid);
    expect(before.due).toBe(true);
    expect(before.current.body).toMatch(/synthetic data only/i);
    await refused(acceptPlatformTerms({ userId: uid, version: "an-older-version" }), "STALE_TERMS");
    await acceptPlatformTerms({ userId: uid, version: before.current.version, ip: "10.9.9.9" });
    const after = await termsStatus(uid);
    expect(after).toMatchObject({ due: false, acceptedVersion: before.current.version });
    const [ev] = await getDb().select().from(auditEvents).where(and(eq(auditEvents.action, "user.terms_accepted"), eq(auditEvents.entityId, uid)));
    expect(ev).toBeDefined();
  });

  it("a key fact statement gives the all-in annual rate, and differs from the headline rate only by the fees", () => {
    const noFee = core.computeKfs([{ lender: "Demo Bank", amountPaise: "1000000000", rateBps: 1075, tenorMonths: 60 }], { feeBps: 0, gstRateBps: 0, minimumFeePaise: 0n });
    expect(Number(noFee.lines[0]!.instalmentPaise)).toBeGreaterThan(21_600_000);
    expect(Number(noFee.lines[0]!.instalmentPaise)).toBeLessThan(21_640_000);
    expect(Math.abs(noFee.facility.aprBps - 1075)).toBeLessThanOrEqual(1);
    const two = core.computeKfs(
      [
        { lender: "Demo Bank", amountPaise: "1500000000", rateBps: 1075, tenorMonths: 60 },
        { lender: "Demo NBFC", amountPaise: "500000000", rateBps: 1250, tenorMonths: 48 },
      ],
      { feeBps: 100, gstRateBps: 1800, minimumFeePaise: 10_000_000n },
    );
    // Fee 1% of ₹2 crore = ₹2,00,000, GST 18% = ₹36,000; shares add up to the paisa.
    expect(two.facility.feesPaise).toBe("23600000");
    expect(two.lines.reduce((s, l) => s + BigInt(l.feesPaise), 0n)).toBe(23_600_000n);
    expect(two.facility.aprBps).toBeGreaterThan(1075);
    expect(BigInt(two.facility.netDisbursedPaise) + BigInt(two.facility.feesPaise)).toBe(BigInt(two.facility.principalPaise));
  });

  it("if the platform acts as a lending service provider, borrowers get a key fact statement before they accept a term sheet", async () => {
    const d = await demoDeal("Legal KFS deal", { amountRupees: 20_000_000, toRoom: true });
    const s = await ctxFor(A.structuring);
    const [bank] = await getDb().select().from(lenders).where(eq(lenders.code, "LN-BANK1"));
    const [dl] = await getDb().select().from(dealLenders).where(and(eq(dealLenders.dealId, d.id), eq(dealLenders.lenderId, bank!.id)));
    await signNda(await ctxFor(A.bankAdmin), { dealLenderId: dl!.id, fullName: "Leela Lender", confirm: true });
    await core.submitCommitment(await ctxFor(A.bankCredit), { dealId: d.id, amountRupees: 20_000_000, ratePct: 10.75, tenorMonths: 60, status: "firm", conditions: "Synthetic" });
    const [c] = await getDb().select().from(commitments).where(eq(commitments.dealId, d.id));
    await core.allocate(s, { dealId: d.id, allocations: [{ commitmentId: c!.id, amountRupees: 20_000_000 }] });
    // Off by default until counsel decides: no statement and acceptance as before.
    const first = await core.issueTermSheet(s, d.id);
    expect(await core.keyFactStatement(await ctxFor(A.owner), first.id)).toBeNull();
    // With LSP mode on, the statement is issued with the term sheet and must be acknowledged first.
    const second = await core.issueTermSheet(s, d.id);
    const k = await withTenant(SYSTEM_CONTEXT, (tx) => core.issueKfsTx(tx, second.id, { enabled: true, cooling_off_days: 3, penal_charges: "Per sanction letter", recovery: "Lender only" }));
    const seen = await core.keyFactStatement(await ctxFor(A.owner), second.id);
    expect(seen?.id).toBe(k!.id);
    expect(show(seen!.body)).toMatch(/aprBps/);
    expect(show(seen!.body)).toMatch(/within 3 days of disbursement/);
    expect(await core.keyFactStatement(await ctxFor(A.textiles), second.id)).toBeNull();
    await refused(core.acceptTermSheet(await ctxFor(A.owner), { termSheetId: second.id, fullName: "Owner Signatory", confirm: true }), "KFS_NOT_ACKNOWLEDGED");
    await core.acknowledgeKfs(await ctxFor(A.owner), k!.id);
    await core.acceptTermSheet(await ctxFor(A.owner), { termSheetId: second.id, fullName: "Owner Signatory", confirm: true });
    const [ev] = await getDb().select().from(auditEvents).where(and(eq(auditEvents.action, "kfs.acknowledged"), eq(auditEvents.entityId, d.id)));
    expect(ev).toBeDefined();
  }, 180_000);

  it("every signature goes through the e-sign adapter, which says plainly when it is a test signature", async () => {
    expect(core.getESign().live).toBe(false);
    const id = await signedLetter();
    const [ev] = await getDb().select().from(auditEvents).where(and(eq(auditEvents.action, "mandate.signed"), eq(auditEvents.entityId, id)));
    expect(show(ev!.after)).toMatch(/"signatureRef":"test-/);
  });
});
