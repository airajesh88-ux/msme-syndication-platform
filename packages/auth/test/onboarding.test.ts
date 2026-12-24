import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { AuthzError } from "@msme/authz";
import {
  completeTask,
  consentRegister,
  createDeal,
  dealDocuments,
  giveConsent,
  myConsents,
  readDocumentVersion,
  reviewDocument,
  runBureauPull,
  runCompanyKyc,
  runGstPull,
  runJob,
  runPersonKyc,
  saveCompanyProfile,
  savePerson,
  scanVersion,
  sendMandateLetter,
  signMandateLetter,
  transitionDeal,
  uploadDocument,
  withdrawConsent,
} from "@msme/core";
import { closeDb, consents, dataPulls, devOutbox, exceptions, fileBlobs, getDb, tasks, workflowInstances } from "@msme/db";
import { completeDemoOnboarding, syntheticPdf } from "../scripts/demo-onboarding";
import { ctxFor, dbError, orgId } from "./helpers";

afterAll(() => closeDb());

const RM = "rm@arranger.example.test";
const ANALYST = "analyst@arranger.example.test";
const T_ADMIN = "owner@textiles.example.test";
const C_ADMIN = "owner@castings.example.test";
const TEXTILES = "Shakti Textiles (synthetic)";

async function stateOf(dealId: string) {
  const [w] = await getDb().select().from(workflowInstances).where(eq(workflowInstances.entityId, dealId));
  return w!.state;
}

/** A Shakti Textiles deal walked to the onboarding stage. */
async function textilesDealAtOnboarding(name: string) {
  const rm = await ctxFor(RM);
  const deal = await createDeal(rm, { name, borrowerOrgId: await orgId(TEXTILES), amountRupees: 20_000_000, loanType: "Working capital" });
  const finish = async () => {
    const state = await stateOf(deal.id);
    const open = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.workflowState, state), eq(tasks.status, "open"), eq(tasks.required, true)));
    for (const t of open) if (t.templateKey !== "sign_mandate") await completeTask(await ctxFor(t.assigneeRole === "borrower_admin" ? T_ADMIN : RM), { taskId: t.id, note: "test" });
  };
  await finish();
  await transitionDeal(rm, { dealId: deal.id, to: "qualified" });
  const letter = await sendMandateLetter(rm, deal.id);
  await signMandateLetter(await ctxFor(T_ADMIN), { letterId: letter.id, fullName: "Tara Textiles", confirm: true });
  await finish();
  await transitionDeal(rm, { dealId: deal.id, to: "mandated" });
  await finish();
  await transitionDeal(rm, { dealId: deal.id, to: "onboarding" });
  return deal;
}

describe("consent", () => {
  it("no data pull happens without a current consent: missing, withdrawn, expired, wrong person, or forced in the database", async () => {
    const admin = await ctxFor(T_ADMIN);
    const analyst = await ctxFor(ANALYST);
    const org = await orgId(TEXTILES);
    await saveCompanyProfile(admin, { legalName: "Shakti Textiles (synthetic)", constitution: "Partnership firm", pan: "AAAFS2002B", gstin: "24AAAFS2002B1Z3" });
    const tara = await savePerson(admin, { fullName: "Tara Textiles", email: T_ADMIN, pan: "AAAPT2002K", isPromoter: true });
    await expect(runCompanyKyc(analyst, org)).rejects.toMatchObject({ code: "NO_CONSENT" });
    await expect(runGstPull(analyst, org)).rejects.toMatchObject({ code: "NO_CONSENT" });
    expect(await getDb().select().from(dataPulls).where(eq(dataPulls.orgId, org))).toHaveLength(0);

    // Company consent covers company and promoter KYC, not a personal bureau check.
    await expect(giveConsent(await ctxFor("accounts@castings.example.test"), { purpose: "kyc_verification", confirm: true })).rejects.toBeInstanceOf(Error);
    const kyc = await giveConsent(admin, { purpose: "kyc_verification", confirm: true });
    expect((await runCompanyKyc(analyst, org)).status).toBe("verified");
    expect((await runPersonKyc(analyst, tara.id)).status).toBe("verified");
    await expect(runBureauPull(analyst, tara.id)).rejects.toMatchObject({ code: "NO_CONSENT" });
    // Tara gives her own personal consent while signed in.
    await giveConsent(admin, { purpose: "bureau_pull", confirm: true });
    expect((await runBureauPull(analyst, tara.id)).score).toBeGreaterThan(600);

    // Withdrawn: refused.
    await withdrawConsent(admin, kyc.id);
    await expect(runCompanyKyc(analyst, org)).rejects.toMatchObject({ code: "NO_CONSENT" });
    // Expired: the job marks it and pulls are refused.
    const gst = await giveConsent(admin, { purpose: "gst_pull", confirm: true });
    await getDb().update(consents).set({ givenAt: new Date(Date.now() - 400 * 86_400_000), expiresAt: new Date(Date.now() - 1000) }).where(eq(consents.id, gst.id));
    await runJob("consents.expire");
    const [expired] = await getDb().select().from(consents).where(eq(consents.id, gst.id));
    expect(expired!.status).toBe("expired");
    await expect(runGstPull(analyst, org)).rejects.toMatchObject({ code: "NO_CONSENT" });

    // The database refuses a pull that points at a withdrawn consent, even from the owner role.
    const msg = await dbError(getDb().insert(dataPulls).values({ orgId: org, kind: "kyc_company", purpose: "kyc_verification", consentId: kyc.id, adapter: "direct", status: "succeeded" }));
    expect(msg).toContain("data pull refused");
    // ...and one for the wrong purpose, and a bureau pull on a company consent.
    const fresh = await giveConsent(admin, { purpose: "kyc_verification", confirm: true });
    expect(await dbError(getDb().insert(dataPulls).values({ orgId: org, kind: "gst", purpose: "gst_pull", consentId: fresh.id, adapter: "direct", status: "succeeded" }))).toContain("data pull refused");
    expect(await dbError(getDb().insert(dataPulls).values({ orgId: org, kind: "bureau", purpose: "bureau_pull", subjectPersonId: tara.id, consentId: fresh.id, adapter: "direct", status: "succeeded" }))).toContain("data pull refused");

    // Every successful pull points at its consent; other borrowers and staff without the permission see nothing.
    const pulls = await getDb().select().from(dataPulls).where(eq(dataPulls.orgId, org));
    expect(pulls).toHaveLength(3);
    expect((await myConsents(await ctxFor(C_ADMIN))).consents.some((c) => c.orgId === org)).toBe(false);
    await expect(consentRegister(await ctxFor("structuring@arranger.example.test"))).rejects.toBeInstanceOf(AuthzError);
    expect((await consentRegister(await ctxFor("risk@arranger.example.test"))).some((r) => r.c.orgId === org && r.uses > 0)).toBe(true);
  });

  it("test adapter outcomes: individual PAN for a company fails, a PAN ending X goes to manual review", async () => {
    const admin = await ctxFor(T_ADMIN);
    const p = await savePerson(admin, { fullName: "Review Case", email: "review.case@textiles.example.test", pan: "AAAPR3003X", isDirector: true });
    expect((await runPersonKyc(await ctxFor(ANALYST), p.id)).status).toBe("manual_review");
    await expect(savePerson(admin, { fullName: "Bad Pan", pan: "12345", isDirector: true })).rejects.toThrow();
    // Only promoters and directors gate onboarding; keep this case as a guarantor so later tests can pass the gate.
    await savePerson(admin, { id: p.id, fullName: "Review Case", isGuarantor: true });
  });
});

describe("documents", () => {
  it("an uploaded file cannot be opened until its scan marks it clean; infected files never open", async () => {
    const deal = await textilesDealAtOnboarding("Docs test (synthetic)");
    const admin = await ctxFor(T_ADMIN);
    const v = await uploadDocument(admin, { dealId: deal.id, requirementKey: "audited_financials", filename: "fy24.pdf", contentType: "application/pdf", bytes: syntheticPdf("FY24 accounts") }, { scanNow: false });
    expect(v.scanStatus).toBe("pending");
    await expect(readDocumentVersion(admin, v.id)).rejects.toMatchObject({ code: "NOT_SCANNED" });
    await expect(readDocumentVersion(await ctxFor(ANALYST), v.id)).rejects.toMatchObject({ code: "NOT_SCANNED" });
    await expect(reviewDocument(await ctxFor(ANALYST), { documentId: v.documentId, decision: "accepted" })).rejects.toMatchObject({ code: "NOT_SCANNED" });
    await scanVersion(v.id);
    const file = await readDocumentVersion(admin, v.id);
    expect(new TextDecoder().decode(file.bytes)).toContain("FY24 accounts");

    const eicar = new TextEncoder().encode("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
    const bad = await uploadDocument(admin, { dealId: deal.id, requirementKey: "gst_returns", filename: "gst.csv", contentType: "text/csv", bytes: eicar });
    const [scanned] = await getDb().select().from(exceptions).where(eq(exceptions.dedupeKey, `scan:${bad.id}`));
    expect(scanned!.code).toBe("DOC_INFECTED");
    await expect(readDocumentVersion(admin, bad.id)).rejects.toMatchObject({ code: "NOT_SCANNED" });

    // Size, type, and another borrower's deal are refused.
    await expect(uploadDocument(admin, { dealId: deal.id, filename: "big.pdf", contentType: "application/pdf", bytes: new Uint8Array(5 * 1024 * 1024) })).rejects.toMatchObject({ code: "TOO_LARGE" });
    await expect(uploadDocument(admin, { dealId: deal.id, filename: "x.exe", contentType: "application/octet-stream", bytes: new Uint8Array(10) })).rejects.toMatchObject({ code: "BAD_TYPE" });
    await expect(uploadDocument(await ctxFor(C_ADMIN), { dealId: deal.id, filename: "a.pdf", contentType: "application/pdf", bytes: syntheticPdf("x") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Stored bytes are write-once.
    expect(await dbError(getDb().update(fileBlobs).set({ contentType: "text/plain" }).where(eq(fileBlobs.key, v.storageKey)))).toContain("write-once");
  });

  it("flags signs of editing in PDFs for reviewers only; new versions need a fresh review; rejection tells the borrower", async () => {
    const deal = await textilesDealAtOnboarding("Tamper test (synthetic)");
    const admin = await ctxFor(T_ADMIN);
    const edited = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Producer (iLovePDF) /CreationDate (D:20240101) /ModDate (D:20250601) >> endobj\n%%EOF\n2 0 obj << >> endobj\n%%EOF\n");
    const v = await uploadDocument(admin, { dealId: deal.id, requirementKey: "bank_statements", filename: "bank.pdf", contentType: "application/pdf", bytes: edited });
    const staff = await dealDocuments(await ctxFor(ANALYST), deal.id);
    const flags = staff.rows.find((r) => r.item.key === "bank_statements")!.current!.tamperFlags as { code: string }[];
    expect(flags.map((f) => f.code).sort()).toEqual(["EDITING_TOOL", "INCREMENTAL_UPDATES", "MODIFIED_AFTER_CREATION"]);
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.dedupeKey, `tamper:${v.id}`));
    expect(ex!.code).toBe("DOC_TAMPER_FLAG");
    const mine = await dealDocuments(admin, deal.id);
    expect(mine.rows.find((r) => r.item.key === "bank_statements")!.current!.tamperFlags).toBeNull();

    const analyst = await ctxFor(ANALYST);
    await expect(reviewDocument(analyst, { documentId: v.documentId, decision: "rejected" })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await reviewDocument(analyst, { documentId: v.documentId, decision: "rejected", note: "Statement was edited; send the bank's original" });
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, T_ADMIN));
    expect(mail.some((m) => m.subject?.includes("upload") && m.body.includes("edited"))).toBe(true);
    const v2 = await uploadDocument(admin, { dealId: deal.id, requirementKey: "bank_statements", filename: "bank-original.pdf", contentType: "application/pdf", bytes: syntheticPdf("original") });
    expect(v2.docVersion).toBe(2);
    const row = (await dealDocuments(analyst, deal.id)).rows.find((r) => r.item.key === "bank_statements")!;
    expect(row.doc!.reviewStatus).toBe("pending");
    expect(row.versions).toHaveLength(2);
    await expect(reviewDocument(await ctxFor(C_ADMIN), { documentId: v2.documentId, decision: "accepted" })).rejects.toBeInstanceOf(AuthzError);
  });

  it("the checklist and identity checks gate the move to analysis, and finish the onboarding tasks", async () => {
    const deal = await textilesDealAtOnboarding("Gate test (synthetic)");
    const rm = await ctxFor(RM);
    await expect(transitionDeal(rm, { dealId: deal.id, to: "analysis" })).rejects.toMatchObject({ code: "ONBOARDING_INCOMPLETE" });
    const [docsTask] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.templateKey, "upload_financials")));
    await expect(completeTask(await ctxFor("owner@textiles.example.test"), { taskId: docsTask!.id, note: "done" })).rejects.toBeTruthy();

    // Reminders go out once, then wait three days.
    const before = (await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, T_ADMIN))).length;
    await runJob("documents.reminders");
    await runJob("documents.reminders");
    const after = (await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, T_ADMIN))).filter((m) => m.subject?.startsWith("Documents still needed")).length;
    expect(after).toBeGreaterThanOrEqual(1);
    expect((await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, T_ADMIN))).length - before).toBeLessThanOrEqual(3);

    await completeDemoOnboarding(deal.id, TEXTILES);
    const done = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.workflowState, "onboarding")));
    expect(done.filter((t) => t.required).every((t) => t.status === "done")).toBe(true);
    await transitionDeal(rm, { dealId: deal.id, to: "analysis" });
    expect(await stateOf(deal.id)).toBe("analysis");
  });
});
