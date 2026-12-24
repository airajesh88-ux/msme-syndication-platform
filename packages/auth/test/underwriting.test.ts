import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { AuthzError } from "@msme/authz";
import {
  addCollateral,
  agencyInbox,
  assignAgency,
  CHAMPION_SCORECARD,
  clearFraudFlag,
  computeRatios,
  createDeal,
  decideAgencyReport,
  importSpread,
  loadPrincipal,
  PROFILE_TEMPLATE,
  recordFieldVisit,
  runFraudChecks,
  runGapAnalysis,
  runScorecards,
  saveCompanyProfile,
  saveMappings,
  saveStatement,
  scoreWith,
  securityCover,
  setDealTerms,
  submitAgencyReport,
  underwritingView,
  type LenderProfile,
  type RequestContext,
} from "@msme/core";
import { agencyAssignments, attachments, authUser, closeDb, collaterals, deals, fraudFlags, getDb, lenderGaps, lenderProfileVersions, lenders, memberships, organizations, scores, tasks, withTenant } from "@msme/db";
import { ctxFor, dbError, orgId, userId } from "./helpers";

afterAll(() => closeDb());

// Golden case, worked by hand (rupees): revenue 1000, materials 600, staff 100, other 100 → EBITDA 200.
// Depreciation 30, interest 40, tax 35, PAT 95. Current assets 150+200+50+20 = 420; current liabilities
// 150+50+120+30 = 350. Debt 300+50+150 = 500. Net worth 400. Prior-year revenue 800.
const GOLDEN = { revenue: 1000, cogs: 600, employee_costs: 100, other_opex: 100, depreciation: 30, interest: 40, tax: 35, pat: 95, inventory: 150, receivables: 200, cash: 50, other_current_assets: 20, equity: 400, long_term_debt: 300, current_maturities: 50, short_term_debt: 150, payables: 120, other_current_liabilities: 30 };
const paise = (o: Record<string, number>, scale = 1) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(BigInt(v * scale) * 100n)]));

describe("ratio, scorecard and security cover engines (golden cases)", () => {
  it("ratios match the hand-worked case", () => {
    const r = computeRatios([{ fiscalYear: "FY2025", lines: paise(GOLDEN) }, { fiscalYear: "FY2024", lines: paise({ revenue: 800 }) }], { amountPaise: "30000", tenorMonths: 60, ratePct: 11 })!;
    expect(r).toMatchObject({
      fiscalYear: "FY2025", revenue: 1000, ebitda: 200, ebitdaMarginPct: 20, revenueGrowthPct: 25, totalDebt: 500,
      debtToEbitda: 2.5, interestCover: 5, currentRatio: 1.2, tolTnw: 1.63, dscr: 1.83, patMarginPct: 9.5,
    });
    // With a ₹300 loan over 5 years at 11%: 165 / (40 + 50 + 60 + 33) = 0.90.
    expect(r.dscrWithProposed).toBe(0.9);
  });

  it("the champion scorecard scores the hand-worked inputs", () => {
    const mid = scoreWith(CHAMPION_SCORECARD, { dscrWithProposed: 0.9, debtToEbitda: 2.5, currentRatio: 1.2, securityCover: 1.6, vintageYears: 8, bureauScore: 700, pillarAverage: 3, openRedFlags: 0 });
    expect(mid.breakdown.map((b) => b.points)).toEqual([0, 10, 6, 15, 10, 6, 6, 10]);
    expect(mid).toMatchObject({ total: 63, grade: "C" });
    const best = scoreWith(CHAMPION_SCORECARD, { dscrWithProposed: 1.8, debtToEbitda: 1.2, currentRatio: 1.5, securityCover: 2, vintageYears: 12, bureauScore: 780, pillarAverage: 4.2, openRedFlags: 0 });
    expect(best).toMatchObject({ total: 100, grade: "A" });
    const missing = scoreWith(CHAMPION_SCORECARD, { dscrWithProposed: 1.8 });
    expect(missing.breakdown.filter((b) => b.note === "missing")).toHaveLength(7);
    expect(missing.grade).toBe("D");
  });

  it("security cover matches hand-worked examples for three lender profiles", () => {
    // Loan ₹1,000. Land ₹1,000, machinery ₹500, stock ₹400, promoter guarantee ₹2,000.
    const cols = [
      { securityType: "land_building", marketValuePaise: "100000" },
      { securityType: "plant_machinery", marketValuePaise: "50000" },
      { securityType: "stock_debtors", marketValuePaise: "40000" },
      { securityType: "personal_guarantee", marketValuePaise: "200000" },
    ];
    // A (template): land less 30% = 700, machinery less 40% = 300, stock less 25% = 300 → 1,300 → 1.30.
    expect(securityCover(cols, PROFILE_TEMPLATE, "100000")).toMatchObject({ cover: 1.3, countedPaise: "130000" });
    // B (strict bank): only land, less 50% = 500 → 0.50.
    expect(securityCover(cols, { security: [{ type: "land_building", haircutPct: 50 }, { type: "fixed_deposit", haircutPct: 0 }] }, "100000")).toMatchObject({ cover: 0.5, countedPaise: "50000" });
    // C (NBFC): land less 20% = 800, machinery less 30% = 350, stock less 20% = 320, guarantee less 90% = 200 → 1,670 → 1.67.
    expect(securityCover(cols, { security: [{ type: "land_building", haircutPct: 20 }, { type: "plant_machinery", haircutPct: 30 }, { type: "stock_debtors", haircutPct: 20 }, { type: "personal_guarantee", haircutPct: 90 }] }, "100000")).toMatchObject({ cover: 1.67, countedPaise: "167000" });
  });
});

let dealId = "";
let borrowerOrg = "";
const analyst = () => ctxFor("analyst@arranger.example.test");

async function lenderWith(name: string, profile: LenderProfile) {
  const db = getDb();
  const [org] = await db.insert(organizations).values({ type: "lender", name, isSynthetic: true }).returning();
  const [l] = await db.insert(lenders).values({ orgId: org!.id, code: `LN-T${Math.floor(Math.random() * 1e6)}`, lenderType: "nbfc", feeBps: 50, status: "active", kybStatus: "verified" }).returning();
  await db.insert(lenderProfileVersions).values({ lenderId: l!.id, orgId: org!.id, versionNo: 1, status: "active", profile, changeNote: "test", proposedBy: await userId("rm@arranger.example.test") });
  return l!;
}

beforeAll(async () => {
  const db = getDb();
  const [org] = await db.insert(organizations).values({ type: "borrower", name: `Underwriting Castings ${Date.now()} (synthetic)`, isSynthetic: true }).returning();
  borrowerOrg = org!.id;
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: "UW Admin", email: `uw-${Date.now()}@castings.example.test` }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: org!.id, roleKey: "borrower_admin" });
  const admin: RequestContext = { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "t" } };
  await saveCompanyProfile(admin, { legalName: "Underwriting Castings Pvt Ltd (synthetic)", constitution: "Private limited company", pan: "AAACU5005U", incorporatedOn: "2015-04-01" });
  const d = await createDeal(await ctxFor("rm@arranger.example.test"), { name: "Underwriting deal", borrowerOrgId: org!.id, amountRupees: 50_000_000, loanType: "Term loan" });
  dealId = d.id;
});

describe("underwriting workspace (M8)", () => {
  it("imports a borrower's statement once its labels are mapped, and works out the ratios", async () => {
    const a = await analyst();
    const csv = ["Particulars,FY2025,FY2024", "Sales,1000000000,800000000", "Raw material consumed,600000000,500000000", "Salaries,100000000,90000000", "Admin expenses,100000000,80000000", "Rounding,1,1"].join("\n");
    const first = await importSpread(a, { dealId, csv });
    expect(first).toMatchObject({ status: "needs_mapping", unmapped: ["Sales", "Raw material consumed", "Salaries", "Admin expenses", "Rounding"] });
    await saveMappings(a, { dealId, mappings: [{ label: "Sales", key: "revenue" }, { label: "Raw material consumed", key: "cogs" }, { label: "Salaries", key: "employee_costs" }, { label: "Admin expenses", key: "other_opex" }, { label: "Rounding", key: "ignore" }] });
    const second = await importSpread(a, { dealId, csv });
    expect(second).toMatchObject({ status: "saved", years: ["FY2025", "FY2024"] });
    // Complete the latest year by hand (amounts in rupees, ×1,000,000 of the golden case).
    await saveStatement(a, { dealId, fiscalYear: "FY2025", linesRupees: Object.fromEntries(Object.entries(GOLDEN).map(([k, v]) => [k, v * 1_000_000])) });
    await setDealTerms(a, { dealId, tenorMonths: 60, sector: "Castings and forgings" });
    const v = await underwritingView(a, dealId);
    expect(v.ratios).toMatchObject({ ebitda: 200_000_000, debtToEbitda: 2.5, dscr: 1.83, revenueGrowthPct: 25 });
    // ₹5 crore over 5 years at 11%: 165m / (90m + 10m + 5.5m) = 1.56.
    expect(v.ratios!.dscrWithProposed).toBe(1.56);
  });

  it("gap analysis excludes a lender on a hard limit and turns soft gaps into tasks", async () => {
    const a = await analyst();
    await addCollateral(a, { dealId, securityType: "land_building", description: "Factory land and building (synthetic)", ownerName: "The company", marketValueRupees: 60_000_000 });
    const base = structuredClone(PROFILE_TEMPLATE);
    base.hardLimits.minSecurityCover = 0.8;
    base.hardLimits.maxDebtToEbitda = 3;
    base.diligence = { auditedYears: 3, required: ["valuation_report", "field_visit"] };
    const softLender = await lenderWith(`Soft Gap Lender ${Date.now()} (synthetic)`, base);
    const strict = structuredClone(base);
    strict.hardLimits.minDscr = 1.75;
    strict.hardLimits.tenorMaxMonths = 36;
    const hardLender = await lenderWith(`Strict Lender ${Date.now()} (synthetic)`, strict);
    const r = await runGapAnalysis(a, dealId);
    const soft = r.results.find((x) => x.lenderId === softLender.id)!;
    const hard = r.results.find((x) => x.lenderId === hardLender.id)!;
    expect(hard.result).toBe("hard_fail");
    expect((hard.hardFails as { key: string }[]).map((g) => g.key).sort()).toEqual(["dscr", "tenor"]);
    expect(soft.result).toBe("soft_gaps");
    expect(soft.securityCover).toBe(0.84); // ₹6 crore less 30% = ₹4.2 crore, over ₹5 crore
    const softKeys = (soft.softGaps as { key: string }[]).map((g) => g.key).sort();
    expect(softKeys).toEqual(["audited_years", "bureau", "diligence_field_visit", "diligence_valuation_report"]);
    const made = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), inArray(tasks.templateKey, softKeys.map((k) => `gap_${k}`)), eq(tasks.status, "open")));
    expect(made.map((t) => t.templateKey).sort()).toEqual(softKeys.map((k) => `gap_${k}`));
    expect(made.every((t) => t.assigneeRole === "credit_analyst")).toBe(true);
    // Running again makes no duplicate tasks.
    await runGapAnalysis(a, dealId);
    const again = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), inArray(tasks.templateKey, softKeys.map((k) => `gap_${k}`)), eq(tasks.status, "open")));
    expect(again).toHaveLength(softKeys.length);
    const saved = await getDb().select().from(lenderGaps).where(eq(lenderGaps.lenderId, hardLender.id));
    expect(saved[0]!.profileVersionId).toBeTruthy();
  });

  it("an agency values the collateral; it sees only its own work and cannot accept it; staff accept and the register updates", async () => {
    const a = await analyst();
    const [col] = await getDb().select().from(collaterals).where(eq(collaterals.dealId, dealId));
    const agencyOrg = await orgId("Demo Valuers LLP (synthetic)");
    const asg = await assignAgency(a, { dealId, agencyOrgId: agencyOrg, kind: "valuation", collateralId: col!.id, instructions: "Value the factory land and building at market and distress value", dueDays: 5 });
    const valuer = await ctxFor("valuer@valuers.example.test");
    const inbox = await agencyInbox(valuer);
    expect(inbox.map((x) => x.a.id)).toContain(asg.id);
    expect(inbox.every((x) => x.a.agencyOrgId === agencyOrg)).toBe(true);
    // The agency can read this deal, and no other deal.
    const seen = await withTenant({ userId: await userId("valuer@valuers.example.test"), orgId: agencyOrg, platform: false }, (tx) => tx.select({ id: deals.id }).from(deals));
    expect(seen.map((d) => d.id)).toEqual(expect.arrayContaining([dealId]));
    expect(seen.length).toBe(new Set((await getDb().select({ d: agencyAssignments.dealId }).from(agencyAssignments).where(eq(agencyAssignments.agencyOrgId, agencyOrg))).map((x) => x.d)).size);
    // It cannot mark its own report accepted.
    const msg = await dbError(withTenant({ userId: await userId("valuer@valuers.example.test"), orgId: agencyOrg, platform: false }, (tx) => tx.update(agencyAssignments).set({ status: "accepted" }).where(eq(agencyAssignments.id, asg.id))));
    expect(msg).toMatch(/only submit its report/);
    await submitAgencyReport(valuer, { assignmentId: asg.id, report: { filename: "valuation.pdf", contentType: "application/pdf", bytes: new Uint8Array(Buffer.from("%PDF-1.4\n% synthetic valuation\n%%EOF\n")) }, valuationRupees: 70_000_000, remarks: "Market value ₹7 crore; distress value ₹5.6 crore (synthetic)" });
    await expect(submitAgencyReport(valuer, { assignmentId: asg.id, report: { filename: "v2.pdf", contentType: "application/pdf", bytes: new Uint8Array(Buffer.from("%PDF-1.4\n%%EOF\n")) }, valuationRupees: 1, remarks: "again please" })).rejects.toMatchObject({ code: "CLOSED" });
    await decideAgencyReport(a, { assignmentId: asg.id, decision: "accept" });
    const [after] = await getDb().select().from(collaterals).where(eq(collaterals.id, col!.id));
    expect(after!.marketValuePaise).toBe(7_000_000_000n);
    expect(after!.valuationSource).toBe("agency");
  });

  it("records a field visit with the device's location and photos", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const v = await recordFieldVisit(await analyst(), { dealId, visitedOn: "2026-12-20", observations: "Two shifts running; stock matches the statement (synthetic visit)", checklist: { plant_running: "yes", stock_seen: "yes" }, latitude: 18.52, longitude: 73.85, photos: [{ filename: "shopfloor.png", contentType: "image/png", bytes: png, latitude: 18.5201, longitude: 73.8501, takenAt: new Date("2026-12-20T05:30:00Z") }] });
    const [photo] = await getDb().select().from(attachments).where(eq(attachments.id, (v.photoIds as string[])[0]!));
    expect(photo).toMatchObject({ kind: "visit_photo", latitude: 18.5201, longitude: 73.8501, scanStatus: "clean" });
    expect(photo!.takenAt!.toISOString()).toBe("2026-12-20T05:30:00.000Z");
  });

  it("scores with the champion and the challenger, each locked to its configuration version", async () => {
    const out = await runScorecards(await analyst(), dealId);
    expect(out.map((o) => o.role).sort()).toEqual(["challenger", "champion"]);
    for (const o of out) {
      expect(o.configVersionNo).toBeGreaterThanOrEqual(1);
      expect(o.grade).toMatch(/^[ABCD]$/);
    }
    const stored = await getDb().select().from(scores).where(eq(scores.dealId, dealId));
    expect(stored.length).toBeGreaterThanOrEqual(2);
  });

  it("raises a red flag on a revenue jump; the analyst cannot clear it, a credit officer can with a note", async () => {
    const a = await analyst();
    await saveStatement(a, { dealId, fiscalYear: "FY2024", linesRupees: { revenue: 500_000_000 } });
    const r = await runFraudChecks(a, dealId);
    expect(r.found).toContain("REVENUE_JUMP");
    const [flag] = await getDb().select().from(fraudFlags).where(and(eq(fraudFlags.dealId, dealId), eq(fraudFlags.code, "REVENUE_JUMP"), eq(fraudFlags.status, "open")));
    // A fresh analyst: the shared analyst account may be promoted by another test running at the same time.
    const db = getDb();
    const [fresh] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: "Fresh Analyst", email: `fresh-analyst-${Date.now()}@arranger.example.test` }).returning();
    await db.insert(memberships).values({ userId: fresh!.id, orgId: await orgId("Arranger Platform (demo)"), roleKey: "credit_analyst" });
    const freshCtx: RequestContext = { principal: (await loadPrincipal({ userId: fresh!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "t" } };
    await expect(clearFraudFlag(freshCtx, { flagId: flag!.id, note: "New export order explains the jump" })).rejects.toBeInstanceOf(AuthzError);
    await expect(clearFraudFlag(await ctxFor("officer@arranger.example.test"), { flagId: flag!.id, note: "short" })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await clearFraudFlag(await ctxFor("officer@arranger.example.test"), { flagId: flag!.id, note: "New export order explains the jump; order copy on file" });
    // A cleared flag does not come back until it is found again.
    const again = await runFraudChecks(a, dealId);
    expect(again.newFlags).toBe(1);
    expect(borrowerOrg).toBeTruthy();
  });
});
