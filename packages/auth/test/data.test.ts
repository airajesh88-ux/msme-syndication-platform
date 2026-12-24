import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { syntheticStatementCsv, VendorError, type GstMonthlyAdapter, type McaFiling } from "@msme/adapters";
import {
  createDeal,
  dealData,
  enterFigure,
  giveConsent,
  loadPrincipal,
  MockGstMonthlyAdapterForTests,
  readBankStatements,
  runAllPulls,
  runCrossChecks,
  runPull,
  saveCompanyProfile,
  setDataSources,
  uploadDocument,
  type RequestContext,
} from "@msme/core";
import { adapterHealth, authUser, closeDb, dataPoints, dataPulls, exceptions, getDb, integrationCalls, memberships, organizations, tasks } from "@msme/db";
import { ctxFor, dbError } from "./helpers";

afterAll(() => closeDb());

const GSTIN = "29AAACD7007D1Z5";
let admin: RequestContext;
let dealId = "";

beforeAll(async () => {
  // An isolated synthetic borrower with its own admin, so other test files are unaffected.
  const db = getDb();
  const [org] = await db.insert(organizations).values({ type: "borrower", name: `Data Layer Forge ${Date.now()} (synthetic)`, isSynthetic: true }).returning();
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: "Data Admin", email: `data-${Date.now()}@forge.example.test` }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: org!.id, roleKey: "borrower_admin" });
  admin = { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "test", ip: "127.0.0.1" } };
  await saveCompanyProfile(admin, { legalName: "Data Layer Forge Pvt Ltd (synthetic)", constitution: "Private limited company", pan: "AAACD7007D", gstin: GSTIN });
  await giveConsent(admin, { purpose: "kyc_verification", confirm: true });
  await giveConsent(admin, { purpose: "bank_statement_analysis", confirm: true });
  const d = await createDeal(await ctxFor("rm@arranger.example.test"), { name: "Data layer deal", borrowerOrgId: org!.id, amountRupees: 80_000_000, loanType: "Term loan" });
  dealId = d.id;
});

const analyst = () => ctxFor("analyst@arranger.example.test");

describe("data layer (M7)", () => {
  it("refuses a pull without the matching consent, then records every figure with its source", async () => {
    const a = await analyst();
    await expect(runPull(a, dealId, "gst_monthly")).rejects.toMatchObject({ code: "NO_CONSENT" });
    await giveConsent(admin, { purpose: "gst_pull", confirm: true });
    const all = await runAllPulls(a, dealId);
    for (const k of ["gst_monthly", "mca", "litigation", "aa_statements"]) expect((all[k] as { status: string }).status).toBe("succeeded");
    const pts = await getDb().select().from(dataPoints).where(eq(dataPoints.dealId, dealId));
    expect(new Set(pts.map((p) => p.field))).toEqual(new Set(["gst.monthly_turnover", "gst.filings_on_time", "mca.master", "mca.filings", "litigation.cases", "bank.monthly"]));
    for (const p of pts) {
      expect(p.source).toBeTruthy();
      expect(p.dataPullId).toBeTruthy();
      const [pull] = await getDb().select().from(dataPulls).where(eq(dataPulls.id, p.dataPullId!));
      expect(pull!.consentId).toBeTruthy();
    }
    const view = await dealData(a, dealId);
    expect(view.points.length).toBe(pts.length);
    // A later pull supersedes the earlier figure; the earlier one stays on record.
    await runPull(a, dealId, "gst_monthly");
    const gst = await getDb().select().from(dataPoints).where(and(eq(dataPoints.dealId, dealId), eq(dataPoints.field, "gst.monthly_turnover")));
    expect(gst).toHaveLength(2);
    expect(gst.filter((p) => p.supersededAt === null)).toHaveLength(1);
  });

  it("reads an uploaded CSV statement into figures linked to the file version", async () => {
    await uploadDocument(admin, { dealId, requirementKey: "bank_statements", filename: "statement.csv", contentType: "text/csv", bytes: Buffer.from(syntheticStatementCsv(GSTIN)) }, { scanNow: true });
    const r = await readBankStatements(await analyst(), dealId);
    expect(r.status).toBe("read");
    const [p] = await getDb().select().from(dataPoints).where(and(eq(dataPoints.dealId, dealId), eq(dataPoints.source, "bank_statement_upload")));
    expect(p!.documentVersionId).toBeTruthy();
    expect((p!.value as unknown[]).length).toBe(12);
  });

  it("cross-checks pass when sources agree and raise an exception when they do not", async () => {
    const a = await analyst();
    const [filed] = await getDb().select().from(dataPoints).where(and(eq(dataPoints.dealId, dealId), eq(dataPoints.field, "mca.filings")));
    const latest = BigInt((filed!.value as McaFiling[])[0]!.revenuePaise);
    await enterFigure(a, { dealId, field: "audited.revenue", amountRupees: Number(latest / 100n), note: "From the audited accounts PDF, page 4" });
    const ok = await runCrossChecks(a, dealId);
    expect(Object.fromEntries(ok.map((c) => [c.checkKey, c.status]))).toEqual({ gst_vs_bank: "pass", aa_vs_upload: "pass", audited_vs_mca: "pass" });

    await enterFigure(a, { dealId, field: "audited.revenue", amountRupees: Number((latest * 110n) / 10000n), note: "Restated figure from the CA" });
    const bad = await runCrossChecks(a, dealId);
    const mca = bad.find((c) => c.checkKey === "audited_vs_mca")!;
    expect(mca.status).toBe("mismatch");
    expect(mca.exceptionId).toBeTruthy();
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.id, mca.exceptionId!));
    expect(ex!.code).toBe("DATA_MISMATCH");
    expect(ex!.controlCode).toBe("DATA-01");
    // Running again keeps one open exception for the same mismatch.
    const again = await runCrossChecks(a, dealId);
    expect(again.find((c) => c.checkKey === "audited_vs_mca")!.exceptionId).toBe(mca.exceptionId);
  });

  it("a failing source is retried, then a person gets a fallback task; repeated failures pause the source and raise an exception", async () => {
    const a = await analyst();
    const down: GstMonthlyAdapter = { name: "test-gst-down", monthly: async () => { throw new VendorError("test-gst-down", "timed out"); } };
    setDataSources({ gst: down });
    try {
      const r1 = await runPull(a, dealId, "gst_monthly");
      expect(r1).toMatchObject({ status: "failed", attempts: 3 });
      const calls = await getDb().select().from(integrationCalls).where(and(eq(integrationCalls.adapter, "test-gst-down"), eq(integrationCalls.status, "failed")));
      expect(calls.length).toBe(3);
      const [task] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "data_fallback_gst_monthly"), eq(tasks.status, "open")));
      expect(task!.assigneeRole).toBe("credit_analyst");
      expect(task!.href).toBe(`/staff/deals/${dealId}/data`);
      await runPull(a, dealId, "gst_monthly");
      await runPull(a, dealId, "gst_monthly");
      const [h] = await getDb().select().from(adapterHealth).where(eq(adapterHealth.adapter, "test-gst-down"));
      expect(h!.state).toBe("open");
      const open = await getDb().select().from(exceptions).where(and(eq(exceptions.code, "DATA_SOURCE_DOWN"), eq(exceptions.entityId, "test-gst-down"), eq(exceptions.status, "open")));
      expect(open).toHaveLength(1);
      // While paused, no call is made at all.
      const r4 = await runPull(a, dealId, "gst_monthly");
      expect(r4.status).toBe("skipped");
      expect((await getDb().select().from(integrationCalls).where(eq(integrationCalls.adapter, "test-gst-down"))).length).toBe(9);
      // Keying the figure in by hand finishes the fallback task.
      await enterFigure(a, { dealId, field: "gst.monthly_turnover", months: "2026-01: 50000000, 2026-02: 52000000, 2026-03: 51000000", note: "From GSTR-3B PDFs sent by the borrower" });
      const [done] = await getDb().select().from(tasks).where(eq(tasks.id, task!.id));
      expect(done!.status).toBe("done");
    } finally {
      setDataSources({ gst: new MockGstMonthlyAdapterForTests() });
    }
  });

  it("recorded figures cannot be changed, and only staff can pull data", async () => {
    const [p] = await getDb().select().from(dataPoints).where(eq(dataPoints.dealId, dealId)).limit(1);
    expect(await dbError(getDb().update(dataPoints).set({ value: { tampered: true } }).where(eq(dataPoints.id, p!.id)))).toMatch(/cannot be changed/);
    await expect(runPull(admin, dealId, "mca")).rejects.toThrow();
    await expect(runPull(await ctxFor("rm@arranger.example.test"), dealId, "mca")).rejects.toThrow();
  });
});
