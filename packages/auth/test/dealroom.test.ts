import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  acceptTermSheet,
  addCollateral,
  allocate,
  answerQuestion,
  askQuestion,
  band,
  createDeal,
  createStageTasks,
  decideLender,
  declineOpportunity,
  DEFAULT_SECTIONS,
  downloadRoomItem,
  fitScore,
  issueTermSheet,
  lenderDealRoom,
  lenderOpportunities,
  loadPrincipal,
  PROFILE_TEMPLATE,
  releaseAnswer,
  roomStaffView,
  runMatching,
  saveCompanyProfile,
  saveMemo,
  saveStatement,
  sendTeasers,
  setDealTerms,
  shareInRoom,
  shortlistLenders,
  signNda,
  submitCommitment,
  transitionDeal,
  type LenderProfile,
  type RequestContext,
} from "@msme/core";
import { authUser, closeDb, commitments, dealLenders, deals, dealViews, getDb, lenderAgreements, lenderProfileVersions, lenders, memberships, organizations, tasks, withTenant, workflowInstances } from "@msme/db";
import { ctxFor, dbError } from "./helpers";

afterAll(() => closeDb());

const S = "structuring@arranger.example.test";
const stamp = Date.now();
const GOLDEN = { revenue: 1000, cogs: 600, employee_costs: 100, other_opex: 100, depreciation: 30, interest: 40, tax: 35, pat: 95, inventory: 150, receivables: 200, cash: 50, other_current_assets: 20, equity: 400, long_term_debt: 300, current_maturities: 50, short_term_debt: 150, payables: 120, other_current_liabilities: 30 };
const SECTIONS = DEFAULT_SECTIONS.map((s) => (s.key === "risks" || s.key === "conditions" ? { ...s, text: "Written for the deal room test." } : s));
const BORROWER_NAME = `Roomtest Forgings ${stamp} (synthetic)`;

type L = { lender: typeof lenders.$inferSelect; ctx: RequestContext; name: string };
let dealId = "";
let borrowerCtx: RequestContext;
let good: L;
let second: L;
let picky: L;

async function makeLender(name: string, profile: LenderProfile): Promise<L> {
  const db = getDb();
  const [org] = await db.insert(organizations).values({ type: "lender", name, isSynthetic: true }).returning();
  const [l] = await db.insert(lenders).values({ orgId: org!.id, code: `LN-R${Math.floor(Math.random() * 1e7)}`, lenderType: "nbfc", feeBps: 50, status: "active", kybStatus: "verified" }).returning();
  await db.insert(lenderAgreements).values({ lenderId: l!.id, orgId: org!.id, docVersion: 1, feeBps: 50, nonCircumventionMonths: 24, body: "test", sha256: "x", status: "signed", signedAt: new Date() });
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: `${name} admin`, email: `room-${Math.floor(Math.random() * 1e9)}@lender.example.test` }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: org!.id, roleKey: "lender_admin" });
  await db.insert(lenderProfileVersions).values({ lenderId: l!.id, orgId: org!.id, versionNo: 1, status: "active", profile, changeNote: "test", proposedBy: u!.id });
  return { lender: l!, name, ctx: { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "t", ip: "10.0.0.9" } } };
}

beforeAll(async () => {
  const db = getDb();
  const [org] = await db.insert(organizations).values({ type: "borrower", name: BORROWER_NAME, isSynthetic: true }).returning();
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: "Room Admin", email: `room-${stamp}@forgings.example.test` }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: org!.id, roleKey: "borrower_admin" });
  borrowerCtx = { principal: (await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() }))!, meta: { requestId: "t" } };
  await saveCompanyProfile(borrowerCtx, { legalName: BORROWER_NAME, constitution: "Private limited company", pan: "AAACR5005R", incorporatedOn: "2010-04-01" });
  // A ₹4 crore deal taken through an approved memo.
  const d = await createDeal(await ctxFor("rm@arranger.example.test"), { name: "Room test expansion", borrowerOrgId: org!.id, amountRupees: 40_000_000, loanType: "Term loan" });
  dealId = d.id;
  await db.update(workflowInstances).set({ state: "memo_draft" }).where(eq(workflowInstances.entityId, d.id));
  const [deal] = await db.select().from(deals).where(eq(deals.id, d.id));
  await db.transaction((tx) => createStageTasks(tx as never, deal!, "memo_draft" as never, null));
  const a = await ctxFor("analyst@arranger.example.test");
  await saveStatement(a, { dealId, fiscalYear: "FY2025", linesRupees: Object.fromEntries(Object.entries(GOLDEN).map(([k, v]) => [k, v * 1_000_000])) });
  await saveStatement(a, { dealId, fiscalYear: "FY2024", linesRupees: { revenue: 800_000_000 } });
  await setDealTerms(a, { dealId, tenorMonths: 60, sector: "Castings and forgings" });
  await addCollateral(a, { dealId, securityType: "land_building", description: "Forge shop (synthetic)", ownerName: "The company", marketValueRupees: 80_000_000 });
  await saveMemo(a, { dealId, sections: SECTIONS });
  await transitionDeal(a, { dealId, to: "in_approval" });
  await transitionDeal(await ctxFor("head@arranger.example.test"), { dealId, to: "approved", acknowledgeDeviations: true });
  good = await makeLender(`Room Good NBFC ${stamp}`, PROFILE_TEMPLATE);
  second = await makeLender(`Room Second Bank ${stamp}`, { ...PROFILE_TEMPLATE, pricing: { rateMinBps: 1300, rateMaxBps: 1600 } });
  picky = await makeLender(`Room Picky AIF ${stamp}`, { ...PROFILE_TEMPLATE, hardLimits: { ...PROFILE_TEMPLATE.hardLimits, excludedSectors: ["Castings and forgings"], sectors: ["Textiles"] } });
});

describe("matching engine", () => {
  it("scores fit with a reason for every part and bands the teaser figures", () => {
    const f = fitScore({ profile: PROFILE_TEMPLATE, amountPaise: 4_000_000_000n, proposedRatePct: 11, dscr: 1.5, cover: 1.4, sector: "Castings", pastCommitmentsInSector: 1 });
    expect(f.reasons.map((r) => r.part)).toEqual(["pricing", "dscr", "cover", "ticket", "appetite"]);
    expect(f.score).toBe(f.reasons.reduce((a, r) => a + r.points, 0));
    expect(f.reasons.find((r) => r.part === "appetite")!.points).toBe(5);
    expect(band(60_000_000)).toBe("₹5 to ₹10 crore");
    expect(band(null)).toBe("not available");
  });

  it("rules out a lender on a hard limit, ranks the rest, and never lets the excluded lender onto the deal", async () => {
    const run = await runMatching(await ctxFor(S), dealId);
    const res = run.results as { lenderId: string; result: string; score: number | null; reasons: unknown[] }[];
    const r = (l: L) => res.find((x) => x.lenderId === l.lender.id)!;
    expect(r(picky).result).toBe("hard_fail");
    expect(r(picky).score).toBeNull();
    expect(r(good).score!).toBeGreaterThan(r(second).score!); // the second bank prices above the deal's rate
    expect(r(good).reasons).toHaveLength(5);
    await expect(shortlistLenders(await ctxFor(S), { dealId, lenderIds: [picky.lender.id] })).rejects.toMatchObject({ code: "HARD_FAIL" });
    await shortlistLenders(await ctxFor(S), { dealId, lenderIds: [good.lender.id, second.lender.id] });
    expect(await lenderOpportunities(picky.ctx)).toHaveLength(0);
    // Before the borrower approves and the teaser goes out, the shortlisted lender sees nothing either.
    expect(await lenderOpportunities(good.ctx)).toHaveLength(0);
    const [t] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "approve_lenders_r1")));
    expect(t!.status).toBe("open");
  });
});

describe("borrower approval, teaser and NDA", () => {
  it("the borrower approves the list; the teaser names no one; the deal opens only after the NDA", async () => {
    const list = await getDb().select().from(dealLenders).where(eq(dealLenders.dealId, dealId));
    const dl = (l: L) => list.find((x) => x.lenderId === l.lender.id)!;
    // A lender cannot approve itself, and the borrower cannot change a lender's place on the list.
    await expect(decideLender(good.ctx, { dealLenderId: dl(good).id, decision: "approve" })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    expect(await dbError(withTenant({ userId: borrowerCtx.principal.userId, orgId: borrowerCtx.principal.activeOrgId, platform: false }, (tx) => tx.update(dealLenders).set({ rank: 1, status: "borrower_approved" }).where(eq(dealLenders.id, dl(second).id))))).toMatch(/Only the arranger/);
    await decideLender(borrowerCtx, { dealLenderId: dl(good).id, decision: "approve" });
    await decideLender(borrowerCtx, { dealLenderId: dl(second).id, decision: "approve", note: "Fine" });
    const [t] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "approve_lenders_r1")));
    expect(t!.status).toBe("done");
    const sent = await sendTeasers(await ctxFor(S), dealId);
    expect(sent.sent).toBe(2);
    const opp = (await lenderOpportunities(good.ctx))[0]!;
    expect(opp.status).toBe("teaser_sent");
    expect(opp.deal).toBeNull(); // the deal row stays hidden before the NDA
    const teaserText = JSON.stringify(opp.teaser);
    expect(teaserText).not.toContain("Roomtest");
    expect(teaserText).not.toContain("Room test expansion");
    expect(teaserText).not.toContain("AAACR5005R");
    expect(teaserText).toContain("Castings and forgings");
    await expect(lenderDealRoom(good.ctx, dealId)).rejects.toMatchObject({ code: "NO_ACCESS" });
    // A lender cannot rewrite its teaser or skip to the deal room by editing its row.
    expect(await dbError(withTenant({ userId: good.ctx.principal.userId, orgId: good.ctx.principal.activeOrgId, platform: false }, (tx) => tx.update(dealLenders).set({ teaser: { headline: "x" } }).where(eq(dealLenders.id, opp.id))))).toMatch(/Only the arranger/);
    await signNda(good.ctx, { dealLenderId: opp.id, fullName: "Good Lender Admin", confirm: true });
    const room = await lenderDealRoom(good.ctx, dealId);
    expect(room.borrower).toBe(BORROWER_NAME);
    expect(room.grantExpiresAt).toBeTruthy();
    await signNda(second.ctx, { dealLenderId: dl(second).id, fullName: "Second Bank Admin", confirm: true });
  });
});

describe("deal room", () => {
  it("logs every view and download and watermarks the information memorandum", async () => {
    const item = await shareInRoom(await ctxFor(S), { dealId, memo: true });
    await expect(shareInRoom(await ctxFor(S), { dealId, memo: true })).rejects.toMatchObject({ code: "ALREADY_SHARED" });
    const before = (await getDb().select().from(dealViews).where(eq(dealViews.dealId, dealId))).length;
    const room = await lenderDealRoom(good.ctx, dealId);
    expect(room.items.map((i) => i.title)).toContain(item.title);
    const file = await downloadRoomItem(good.ctx, item.id);
    const text = Buffer.from(file.bytes).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain(good.name);
    expect(text).toContain("@lender.example.test"); // the downloading user's email is in the watermark
    const views = await getDb().select().from(dealViews).where(eq(dealViews.dealId, dealId));
    expect(views.length - before).toBe(2);
    expect(views.filter((v) => v.lenderOrgId === good.lender.orgId).map((v) => v.action)).toEqual(expect.arrayContaining(["open_room", "download"]));
    // The excluded lender cannot download, and its attempt changes nothing.
    await expect(downloadRoomItem(picky.ctx, item.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const staff = await roomStaffView(await ctxFor(S), dealId);
    expect(staff.views.length).toBeGreaterThanOrEqual(2);
  });

  it("routes questions to the borrower and shares the released answer with every lender", async () => {
    const q = await askQuestion(good.ctx, { dealId, question: "What share of sales goes to the top two customers?" });
    const [task] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, `question_${q.id}`)));
    expect(task!.assigneeRole).toBe("borrower_finance");
    expect((await lenderDealRoom(second.ctx, dealId)).questions.find((x) => x.id === q.id)).toBeUndefined();
    await answerQuestion(borrowerCtx, { questionId: q.id, answer: "About 55 percent, under long-term contracts." });
    expect((await lenderDealRoom(second.ctx, dealId)).questions.find((x) => x.id === q.id)).toBeUndefined();
    await releaseAnswer(await ctxFor(S), q.id);
    const seen = (await lenderDealRoom(second.ctx, dealId)).questions.find((x) => x.id === q.id);
    expect(seen?.answer).toContain("55 percent");
    const [done] = await getDb().select().from(tasks).where(eq(tasks.id, task!.id));
    expect(done!.status).toBe("done");
  });

  it("commitments, allocation limits, the term sheet and re-matching when a lender declines", async () => {
    await submitCommitment(good.ctx, { dealId, amountRupees: 25_000_000, ratePct: 11, tenorMonths: 60, status: "firm" });
    await submitCommitment(second.ctx, { dealId, amountRupees: 20_000_000, ratePct: 13.5, tenorMonths: 60, status: "indicative" });
    const cs = await getDb().select().from(commitments).where(eq(commitments.dealId, dealId));
    const c = (l: L) => cs.find((x) => x.lenderId === l.lender.id)!;
    // A lender cannot allocate to itself.
    expect(await dbError(withTenant({ userId: good.ctx.principal.userId, orgId: good.ctx.principal.activeOrgId, platform: false }, (tx) => tx.update(commitments).set({ allocatedPaise: 2_500_000_000n }).where(eq(commitments.id, c(good).id))))).toMatch(/Only the arranger allocates/);
    const s = await ctxFor(S);
    await expect(allocate(s, { dealId, allocations: [{ commitmentId: c(second).id, amountRupees: 15_000_000 }] })).rejects.toMatchObject({ code: "NOT_FIRM" });
    await expect(allocate(s, { dealId, allocations: [{ commitmentId: c(good).id, amountRupees: 30_000_000 }] })).rejects.toMatchObject({ code: "OVER_COMMITMENT" });
    await allocate(s, { dealId, allocations: [{ commitmentId: c(good).id, amountRupees: 25_000_000 }] });
    await expect(issueTermSheet(s, dealId)).rejects.toMatchObject({ code: "NOT_FULLY_ALLOCATED" });
    await expect(submitCommitment(good.ctx, { dealId, amountRupees: 10_000_000, ratePct: 11, tenorMonths: 60, status: "firm" })).rejects.toMatchObject({ code: "ALLOCATED" });
    // The second bank declines: its access ends and staff get a re-match task for the shortfall.
    const [dl2] = await getDb().select().from(dealLenders).where(and(eq(dealLenders.dealId, dealId), eq(dealLenders.lenderId, second.lender.id)));
    await declineOpportunity(second.ctx, { dealLenderId: dl2!.id, reason: "Outside our appetite this quarter" });
    await expect(lenderDealRoom(second.ctx, dealId)).rejects.toMatchObject({ code: "NO_ACCESS" });
    const [rematch] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "rematch")));
    expect(rematch!.title).toMatch(/shortfall of ₹1\.5 crore/);
    // The good lender firms up the rest after the allocation is reset, and the term sheet follows.
    await allocate(s, { dealId, allocations: [{ commitmentId: c(good).id, amountRupees: 0 }] });
    await submitCommitment(good.ctx, { dealId, amountRupees: 40_000_000, ratePct: 11, tenorMonths: 60, status: "firm", conditions: "Charge over the forge shop" });
    await allocate(s, { dealId, allocations: [{ commitmentId: c(good).id, amountRupees: 40_000_000 }] });
    const ts = await issueTermSheet(s, dealId);
    expect(ts.body).toContain(`${good.name}: ₹4 crore at 11%`);
    await expect(acceptTermSheet(good.ctx, { termSheetId: ts.id, fullName: "Not the borrower", confirm: true })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    await acceptTermSheet(borrowerCtx, { termSheetId: ts.id, fullName: "Room Admin", confirm: true });
    const staff = await roomStaffView(s, dealId);
    expect(staff.termSheets[0]!.status).toBe("accepted");
  });
});
