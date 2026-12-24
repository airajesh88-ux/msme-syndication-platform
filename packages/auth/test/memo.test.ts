import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  addCollateral,
  buildFigures,
  changedFigures,
  createDeal,
  createStageTasks,
  DEFAULT_SECTIONS,
  findDeviations,
  loadPrincipal,
  memoView,
  openCommittee,
  readAttachment,
  renderMemo,
  saveCompanyProfile,
  saveMemo,
  saveStatement,
  setDealTerms,
  transitionDeal,
  verifySections,
  voteInCommittee,
  type RequestContext,
  type Section,
} from "@msme/core";
import { authUser, closeDb, deals, devOutbox, getDb, memberships, memoDecisions, memoVersions, organizations, tasks, withTenant, workflowInstances } from "@msme/db";
import { ctxFor, dbError } from "./helpers";

afterAll(() => closeDb());

const E = { rm: "rm@arranger.example.test", analyst: "analyst@arranger.example.test", officer: "officer@arranger.example.test", head: "head@arranger.example.test", committee: "committee@arranger.example.test" };
const ctx = (email: string) => ctxFor(email);

const GOOD: Section[] = DEFAULT_SECTIONS.map((s) =>
  s.key === "risks" ? { ...s, text: "Customer concentration in the auto sector; covered by the order book and a debt service reserve." } : s.key === "conditions" ? { ...s, text: "Charge over the factory before disbursement; quarterly stock statements; no new debt without consent." } : s,
);
const GOLDEN = { revenue: 1000, cogs: 600, employee_costs: 100, other_opex: 100, depreciation: 30, interest: 40, tax: 35, pat: 95, inventory: 150, receivables: 200, cash: 50, other_current_assets: 20, equity: 400, long_term_debt: 300, current_maturities: 50, short_term_debt: 150, payables: 120, other_current_liabilities: 30 };

let borrowerOrg = "";
let borrowerEmail = "";

async function dealAt(state: string, amountRupees: number) {
  const d = await createDeal(await ctx(E.rm), { name: `Memo deal ${amountRupees} (synthetic)`, borrowerOrgId: borrowerOrg, amountRupees, loanType: "Term loan" });
  const db = getDb();
  await db.update(workflowInstances).set({ state }).where(eq(workflowInstances.entityId, d.id));
  const [deal] = await db.select().from(deals).where(eq(deals.id, d.id));
  await db.transaction((tx) => createStageTasks(tx as never, deal!, state as never, null));
  const a = await ctx(E.analyst);
  await saveStatement(a, { dealId: d.id, fiscalYear: "FY2025", linesRupees: Object.fromEntries(Object.entries(GOLDEN).map(([k, v]) => [k, v * 1_000_000])) });
  await saveStatement(a, { dealId: d.id, fiscalYear: "FY2024", linesRupees: { revenue: 800_000_000 } });
  await setDealTerms(a, { dealId: d.id, tenorMonths: 60, sector: "Castings and forgings" });
  return d;
}
const stateOf = async (id: string) => (await getDb().select().from(workflowInstances).where(eq(workflowInstances.entityId, id)))[0]!.state;

beforeAll(async () => {
  const db = getDb();
  const [org] = await db.insert(organizations).values({ type: "borrower", name: `Memo Castings ${Date.now()} (synthetic)`, isSynthetic: true }).returning();
  borrowerOrg = org!.id;
  borrowerEmail = `memo-${Date.now()}@castings.example.test`;
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: "Memo Admin", email: borrowerEmail }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: org!.id, roleKey: "borrower_admin" });
  const admin: RequestContext = { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "t" } };
  await saveCompanyProfile(admin, { legalName: "Memo Castings Pvt Ltd (synthetic)", constitution: "Private limited company", pan: "AAACM5005M", incorporatedOn: "2012-04-01" });
});

describe("memo figures and number checks", () => {
  const figs = buildFigures({ amountPaise: 5_000_000_000n, tenorMonths: 60, loanType: "Term loan", sector: "Castings", ratios: { fiscalYear: "FY2025", revenue: 1e9, ebitda: 2e8, ebitdaMarginPct: 20, revenueGrowthPct: 25, debtToEbitda: 2.5, interestCover: 5, currentRatio: 1.2, tolTnw: 1.63, dscr: 1.83, dscrWithProposed: 1.56 }, securityCover: 1.3, bureauScore: 760, vintageYears: 11, pillarAverage: 3.6, score: { total: 63, grade: "C" }, openRedFlags: 0, proposedRatePct: 11 });

  it("fills tokens, accepts numbers that match a figure and refuses ones that do not", () => {
    expect(figs.find((f) => f.key === "amount_crore")!.value).toBe(5);
    expect(figs.find((f) => f.key === "revenue_crore")!.value).toBe(100);
    expect(verifySections(GOOD, figs)).toEqual({ ok: true, problems: [] });
    const typed = verifySections([{ key: "debt", title: "Debt", text: "DSCR with the loan is 1.56 and leverage 2.5 times in FY2025, over 5 years." }], figs);
    expect(typed.ok).toBe(true);
    const wrong = verifySections([{ key: "debt", title: "Debt", text: "DSCR with the loan is 1.9 and revenue is ₹120 crore." }], figs);
    expect(wrong.ok).toBe(false);
    expect(wrong.problems.join(" ")).toMatch(/1\.9.*matches no figure/);
    expect(wrong.problems.join(" ")).toMatch(/120/);
    expect(verifySections([{ key: "x", title: "X", text: "Leverage is {{leverage_ratio}} overall." }], figs).problems[0]).toMatch(/unknown figure/);
    expect(verifySections(DEFAULT_SECTIONS, figs).problems.some((p) => p.includes("placeholder"))).toBe(true);
  });

  it("lists policy deviations and what changed", () => {
    const policy = { min_dscr: 1.75, max_debt_to_ebitda: 4, min_security_cover: 1, min_bureau_score: 700, min_vintage_years: 3, min_pillar_average: 3 };
    expect(findDeviations(figs, policy).map((d) => d.key)).toEqual(["dscr_with_proposed"]);
    const later = figs.map((f) => (f.key === "dscr_with_proposed" ? { ...f, value: 1.2, display: "1.2x" } : f));
    expect(changedFigures(figs, later)).toEqual([{ key: "dscr_with_proposed", label: "DSCR with the proposed loan", was: "1.56x", now: "1.2x" }]);
  });

  it("lays a memo out in each lender format", () => {
    const m = { sections: GOOD, figures: figs };
    expect(renderMemo(m, "nbfc_short").map((s) => s.key)).toEqual(["summary", "debt", "security", "risks", "conditions"]);
    expect(renderMemo(m, "bank_format")[1]!.key).toBe("financials");
    expect(renderMemo(m, "arranger_standard")[0]!.filled).toContain("₹5 crore over 60 months");
  });
});

describe("memo to approval", () => {
  it("needs a verified, current memo; approval acknowledges deviations and files a PDF", async () => {
    const d = await dealAt("memo_draft", 50_000_000);
    const a = await ctx(E.analyst);
    await expect(transitionDeal(a, { dealId: d.id, to: "in_approval" })).rejects.toMatchObject({ code: "MEMO_MISSING" });
    const bad = await saveMemo(a, { dealId: d.id, sections: [...GOOD.slice(0, 3), { key: "debt", title: "Debt", text: "DSCR with the loan is 2.4, comfortably above policy." }] });
    expect(bad.memo.verified).toBe(false);
    expect(bad.closedTask).toBe(false);
    await expect(transitionDeal(a, { dealId: d.id, to: "in_approval" })).rejects.toMatchObject({ code: "MEMO_NOT_VERIFIED" });
    const good = await saveMemo(a, { dealId: d.id, sections: GOOD });
    expect(good.memo.verified).toBe(true);
    expect(good.memo.versionNo).toBe(2);
    expect(good.closedTask).toBe(true);
    const [draftTask] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, d.id), eq(tasks.templateKey, "draft_memo")));
    expect(draftTask!.status).toBe("done");
    // The data changes after the memo: it cannot go to approval until saved again.
    await setDealTerms(a, { dealId: d.id, tenorMonths: 48, sector: "Castings and forgings" });
    await expect(transitionDeal(a, { dealId: d.id, to: "in_approval" })).rejects.toMatchObject({ code: "MEMO_STALE" });
    await saveMemo(a, { dealId: d.id, sections: GOOD });
    await transitionDeal(a, { dealId: d.id, to: "in_approval" });
    // Memo versions cannot be edited, even by the platform.
    expect(await dbError(withTenant({ userId: a.principal.userId, orgId: a.principal.activeOrgId, platform: true }, (tx) => tx.update(memoVersions).set({ verified: true }).where(eq(memoVersions.dealId, d.id))))).toMatch(/cannot be changed|permission denied/);

    const view = await memoView(await ctx(E.head), d.id);
    expect(view.deviations.length).toBeGreaterThan(0); // no collateral, no bureau score, pillars not rated
    expect(view.canApprove).toBe(true);
    expect(view.committee).toBe(false);
    const head = await ctx(E.head);
    await expect(transitionDeal(head, { dealId: d.id, to: "approved" })).rejects.toMatchObject({ code: "DEVIATIONS_NOT_ACKNOWLEDGED" });
    await transitionDeal(head, { dealId: d.id, to: "approved", acknowledgeDeviations: true, reason: "Approved subject to the conditions" });
    expect(await stateOf(d.id)).toBe("approved");
    const [dec] = await getDb().select().from(memoDecisions).where(eq(memoDecisions.dealId, d.id));
    expect(dec).toMatchObject({ decision: "approve", via: "delegated" });
    expect((dec!.acknowledgedDeviations as unknown[]).length).toBe(view.deviations.length);
    const pdf = await readAttachment(head, dec!.pdfAttachmentId!);
    expect(Buffer.from(pdf.bytes).subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
    expect(Buffer.from(pdf.bytes).toString("latin1")).toContain("Customer concentration");
  });

  it("a decline sets a revisit date and tells the borrower", async () => {
    const d = await dealAt("memo_draft", 8_000_000);
    const a = await ctx(E.analyst);
    await saveMemo(a, { dealId: d.id, sections: GOOD });
    await transitionDeal(a, { dealId: d.id, to: "in_approval" });
    const officer = await ctx(E.officer);
    await expect(transitionDeal(officer, { dealId: d.id, to: "declined", reason: "Thin cover", revisitOn: "2020-01-01" })).rejects.toMatchObject({ code: "BAD_DATE" });
    await transitionDeal(officer, { dealId: d.id, to: "declined", reason: "Security cover too thin for the tenor" });
    const [deal] = await getDb().select().from(deals).where(eq(deals.id, d.id));
    expect(deal!.revisitOn! > new Date().toISOString().slice(0, 10)).toBe(true);
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, borrowerEmail));
    expect(mail.at(-1)!.body).toContain(`apply again from ${deal!.revisitOn}`);
    expect(mail.at(-1)!.body).not.toContain("Security cover too thin"); // the internal reason stays internal
  });

  it("above the committee threshold, a quorate committee decides", async () => {
    const d = await dealAt("memo_draft", 60_000_000); // ₹6 crore, above the ₹5 crore committee threshold
    const a = await ctx(E.analyst);
    await addCollateral(a, { dealId: d.id, securityType: "land_building", description: "Factory (synthetic)", ownerName: "The company", marketValueRupees: 90_000_000 });
    await saveMemo(a, { dealId: d.id, sections: GOOD });
    await transitionDeal(a, { dealId: d.id, to: "in_approval" });
    const head = await ctx(E.head);
    await expect(transitionDeal(head, { dealId: d.id, to: "approved", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "OVER_LIMIT" });
    await expect(openCommittee(a, d.id)).rejects.toMatchObject({ code: "NO_PERMISSION" });
    const meeting = await openCommittee(head, d.id);
    expect(meeting).toMatchObject({ quorum: 2, approvalsNeeded: 2 });
    await expect(openCommittee(head, d.id)).rejects.toMatchObject({ code: "ALREADY_OPEN" });
    await expect(voteInCommittee(head, { meetingId: meeting.id, vote: "approve" })).rejects.toMatchObject({ code: "DEVIATIONS_NOT_ACKNOWLEDGED" });
    expect(await voteInCommittee(head, { meetingId: meeting.id, vote: "approve", acknowledgeDeviations: true })).toMatchObject({ decided: false, votes: 1 });
    await expect(voteInCommittee(head, { meetingId: meeting.id, vote: "approve", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "ALREADY_VOTED" });
    const r = await voteInCommittee(await ctx(E.committee), { meetingId: meeting.id, vote: "approve", acknowledgeDeviations: true, note: "Cover is ample" });
    expect(r).toMatchObject({ decided: true, outcome: "approve", approvals: 2 });
    expect(await stateOf(d.id)).toBe("approved");
    const [dec] = await getDb().select().from(memoDecisions).where(eq(memoDecisions.dealId, d.id));
    expect(dec).toMatchObject({ decision: "approve", via: "committee" });
    expect(dec!.pdfAttachmentId).toBeTruthy();
    const v = await memoView(head, d.id);
    expect(v.meeting!.status).toBe("decided");
    expect(v.votes).toHaveLength(2);
  });
});
