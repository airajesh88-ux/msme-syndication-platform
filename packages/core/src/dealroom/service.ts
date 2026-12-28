import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import {
  authUser,
  commitments,
  dealLenders,
  dealQuestions,
  dealRoomItems,
  deals,
  dealViews,
  documents,
  documentVersions,
  lenderProfileVersions,
  lenders,
  matchRuns,
  memoDecisions,
  memoVersions,
  organizations,
  slaTimers,
  SYSTEM_CONTEXT,
  tasks,
  termSheets,
  keyFactStatements,
  withTenant,
  workflowInstances,
  type Tx,
} from "@msme/db";
import { sha256 } from "../crm/documents";
import { act, actorOf, DomainError, read, requireStepUp, type RequestContext } from "../context";
import { notifyRole } from "../controls/exceptions";
import { notifyOrg } from "../crm/notify";
import { getStorage } from "../documents/storage";
import { memoAuthors, renderMemo, submittedBy } from "../memo/service";
import { simplePdf } from "../memo/pdf";
import type { Figure } from "../memo/figures";
import type { LenderProfile } from "../lenders/profile-schema";
import { assessLender, bestCover, dealFacts } from "../underwriting/service";
import { securityCover } from "../underwriting/security";
import { platformOrgId } from "../workflow/config";
import { band, fitScore } from "./matching";
import { getESign } from "../esign/service";
import { issueKfsTx, kfsGateTx } from "../compliance/kfs";
import { closeTimersTx } from "../workflow/sla";

/** Rupees as typed (commas, spaces and ₹ allowed, up to 2 decimals) to integer paise, without floating point. */
const rupeesToPaise = (r: string | number) => {
  const s = String(r).replace(/[,\s₹]/g, "");
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new DomainError("INVALID", "Enter an amount in rupees, like 2,50,00,000 or 1500.50");
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
};
const crore = (p: bigint | string) => Math.round((Number(BigInt(p)) / 1e9) * 100) / 100;

async function dealState(tx: Tx, dealId: string) {
  const [row] = await tx.select({ deal: deals, state: workflowInstances.state }).from(deals).innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id))).where(eq(deals.id, dealId));
  if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
  return row;
}

async function approvedMemoTx(tx: Tx, dealId: string) {
  const [d] = await tx.select({ d: memoDecisions, m: memoVersions }).from(memoDecisions).innerJoin(memoVersions, eq(memoVersions.id, memoDecisions.memoVersionId)).where(and(eq(memoDecisions.dealId, dealId), eq(memoDecisions.decision, "approve"))).orderBy(desc(memoDecisions.decidedAt)).limit(1);
  return d ?? null;
}

const MATCHING_STATES = ["approved", "outreach", "lender_review"];

async function addTask(tx: Tx, t: { orgId: string; dealId: string; dealRef: string; state: string; title: string; role: string; key: string; href: string; hours: number; createdBy: string | null; required?: boolean }) {
  const [open] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.dealId, t.dealId), eq(tasks.templateKey, t.key), eq(tasks.status, "open")));
  if (open) return open.id;
  const dueAt = new Date(Date.now() + t.hours * 3_600_000);
  const [row] = await tx.insert(tasks).values({ orgId: t.orgId, dealId: t.dealId, dealRef: t.dealRef, workflowState: t.state, title: t.title, assigneeRole: t.role, required: t.required ?? false, dueAt, templateKey: t.key, href: t.href, createdBy: t.createdBy }).returning();
  await tx.insert(slaTimers).values({ taskId: row!.id, orgId: t.orgId, dueAt });
  return row!.id;
}

async function closeTasks(tx: Tx, where: { dealId: string; key?: string; id?: string }, by: string, note: string) {
  const now = new Date();
  const done = await tx
    .update(tasks)
    .set({ status: "done", completedAt: now, completedBy: by, completionNote: note, updatedAt: now })
    .where(and(eq(tasks.dealId, where.dealId), eq(tasks.status, "open"), where.key ? eq(tasks.templateKey, where.key) : undefined, where.id ? eq(tasks.id, where.id) : undefined))
    .returning({ id: tasks.id });
  await closeTimersTx(tx, done.map((t) => t.id), now);
}

// ---------------------------------------------------------------- matching (staff)

/**
 * Runs every active lender's current profile against the deal: hard limits rule a lender out,
 * the rest are ranked by fit with the reason for each point. Needs an approved credit memo.
 */
export async function runMatching(ctx: RequestContext, dealId: string) {
  return act(ctx, "matching.manage", {}, async (tx) => {
    const { deal, state } = await dealState(tx, dealId);
    if (!MATCHING_STATES.includes(state)) throw new DomainError("WRONG_STAGE", "Matching starts once credit has approved the deal");
    if (!(await approvedMemoTx(tx, dealId))) throw new DomainError("NOT_APPROVED", "The deal has no approved credit memo");
    const f = await dealFacts(tx, dealId);
    const onDeal = await tx.select({ lenderId: dealLenders.lenderId, round: dealLenders.round }).from(dealLenders).where(eq(dealLenders.dealId, dealId));
    const round = Math.max(0, ...onDeal.map((d) => d.round)) + (onDeal.length ? 1 : 1);
    const profiles = await tx
      .select({ lender: lenders, version: lenderProfileVersions, orgName: organizations.name })
      .from(lenderProfileVersions)
      .innerJoin(lenders, eq(lenders.id, lenderProfileVersions.lenderId))
      .innerJoin(organizations, eq(organizations.id, lenders.orgId))
      .where(and(eq(lenderProfileVersions.status, "active"), eq(lenders.status, "active")));
    const results = [];
    for (const p of profiles) {
      const profile = p.version.profile as LenderProfile;
      const a = assessLender(f, profile);
      const past = deal.sector
        ? (await tx.execute(sql`select count(*)::int as n from commitments c join deals d on d.id = c.deal_id where c.lender_id = ${p.lender.id} and d.sector = ${deal.sector} and c.status = 'firm' and c.deal_id <> ${dealId}`)).rows[0] as { n: number }
        : { n: 0 };
      const fit = a.result === "hard_fail" ? null : fitScore({ profile, amountPaise: deal.amountPaise, proposedRatePct: f.assumptions.proposed_rate_pct, dscr: f.ratios?.dscrWithProposed ?? null, cover: f.collaterals.length ? securityCover(f.collaterals, profile, deal.amountPaise).cover : null, sector: deal.sector, pastCommitmentsInSector: past.n });
      results.push({ lenderId: p.lender.id, lenderOrgId: p.lender.orgId, lenderName: p.orgName, profileVersionNo: p.version.versionNo, result: a.result, hard: a.hard, soft: a.soft, score: fit?.score ?? null, reasons: fit?.reasons ?? [], alreadyOnDeal: onDeal.some((o) => o.lenderId === p.lender.id) });
    }
    results.sort((x, y) => (y.score ?? -1) - (x.score ?? -1));
    const [run] = await tx.insert(matchRuns).values({ dealId, round, results, ranBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "matching.run", entityType: "deal", entityId: dealId, after: { round, eligible: results.filter((r) => r.result !== "hard_fail").map((r) => r.lenderName), excluded: results.filter((r) => r.result === "hard_fail").map((r) => r.lenderName) } });
    return run!;
  });
}

/** Puts lenders from the latest match run on the deal's list and asks the borrower to approve it. */
export async function shortlistLenders(ctx: RequestContext, input: { dealId: string; lenderIds: string[] }) {
  if (!input.lenderIds.length) throw new DomainError("NONE", "Pick at least one lender");
  return act(ctx, "matching.manage", {}, async (tx) => {
    const { deal, state } = await dealState(tx, input.dealId);
    if (!MATCHING_STATES.includes(state)) throw new DomainError("WRONG_STAGE", "Matching starts once credit has approved the deal");
    const [run] = await tx.select().from(matchRuns).where(eq(matchRuns.dealId, input.dealId)).orderBy(desc(matchRuns.ranAt)).limit(1);
    if (!run) throw new DomainError("NO_RUN", "Run matching first");
    const results = run.results as { lenderId: string; lenderOrgId: string; lenderName: string; result: string; soft: unknown[]; score: number | null; reasons: unknown[]; hard: { text: string }[] }[];
    const added: string[] = [];
    for (const id of input.lenderIds) {
      const r = results.find((x) => x.lenderId === id);
      if (!r) throw new DomainError("NOT_IN_RUN", "That lender was not in the latest match run");
      // A lender failing a hard limit never reaches the deal.
      if (r.result === "hard_fail") throw new DomainError("HARD_FAIL", `${r.lenderName} fails a hard limit: ${r.hard.map((h) => h.text).join("; ")}`);
      const [exists] = await tx.select({ id: dealLenders.id }).from(dealLenders).where(and(eq(dealLenders.dealId, input.dealId), eq(dealLenders.lenderId, id)));
      if (exists) continue;
      await tx.insert(dealLenders).values({ dealId: input.dealId, lenderId: id, lenderOrgId: r.lenderOrgId, round: run.round, rank: results.filter((x) => x.result !== "hard_fail").findIndex((x) => x.lenderId === id) + 1, score: r.score, reasons: r.reasons, softGaps: r.soft, addedBy: ctx.principal.userId });
      added.push(r.lenderName);
    }
    if (added.length) {
      await addTask(tx, { orgId: deal.borrowerOrgId, dealId: deal.id, dealRef: deal.code, state, title: "Approve the lenders proposed for your loan", role: "borrower_admin", key: `approve_lenders_r${run.round}`, href: "/borrower/lenders", hours: 72, createdBy: ctx.principal.userId });
      await notifyOrg(tx, deal.borrowerOrgId, `Lenders proposed for ${deal.code}`, `We propose to approach ${added.length} lender(s) for ${deal.name}. Please review the list in the portal and approve or exclude each one. No lender learns your company's name before you approve and it signs a non-disclosure agreement.`, "borrower_admin");
    }
    await writeAudit(tx, actorOf(ctx), { action: "matching.shortlisted", entityType: "deal", entityId: input.dealId, after: { round: run.round, lenders: added } });
    return { added };
  });
}

/** The anonymous teaser: no name, PAN, place or exact figures. */
async function teaserFor(tx: Tx, dealId: string) {
  const f = await dealFacts(tx, dealId);
  const r = f.ratios;
  return {
    headline: `${f.deal.sector ?? "Manufacturing"} business seeks a ${f.deal.loanType.toLowerCase()} of about ₹${crore(f.deal.amountPaise)} crore`,
    sector: f.deal.sector ?? "not recorded",
    loanType: f.deal.loanType,
    amountCrore: crore(f.deal.amountPaise),
    tenorMonths: f.deal.tenorMonths,
    revenueBand: band(r ? r.revenue : null),
    ebitdaMarginPct: r?.ebitdaMarginPct ?? null,
    dscrWithProposed: r?.dscrWithProposed ?? null,
    debtToEbitda: r?.debtToEbitda ?? null,
    securityCover: f.collaterals.length ? bestCover(f).cover : null,
    securityTypes: [...new Set(f.collaterals.map((c) => c.securityType))],
    yearsInBusiness: f.vintageYears === null ? "not available" : f.vintageYears >= 10 ? "10 years or more" : f.vintageYears >= 5 ? "5 to 10 years" : "under 5 years",
  };
}

export function ndaText(p: { lenderName: string; dealCode: string; teaserSha: string; months: number; at: Date }) {
  return [
    `Non-disclosure agreement for opportunity ${p.dealCode}`,
    `Between the arranger and ${p.lenderName} (the lender).`,
    "1. The lender will use the information in the deal room only to assess and, if it chooses, fund this opportunity.",
    "2. The lender will not share the information outside its credit and legal teams and its advisers bound by confidentiality.",
    `3. For ${p.months} months the lender will not deal with the borrower on this opportunity except through the arranger (non-circumvention).`,
    "4. Every view and download in the deal room is recorded and may be shown to the borrower.",
    "5. The lender will delete or return the information if it declines or the opportunity closes, unless law requires it to keep it.",
    `Teaser fingerprint ${p.teaserSha}. Issued ${p.at.toISOString()}. Synthetic proof of concept; not a legal document.`,
  ].join("\n");
}

/** Sends the anonymous teaser and the NDA to every lender the borrower approved. */
export async function sendTeasers(ctx: RequestContext, dealId: string) {
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    const { deal, state } = await dealState(tx, dealId);
    if (!MATCHING_STATES.includes(state)) throw new DomainError("WRONG_STAGE", "Matching starts once credit has approved the deal");
    const ready = await tx.select({ dl: dealLenders, orgName: organizations.name }).from(dealLenders).innerJoin(organizations, eq(organizations.id, dealLenders.lenderOrgId)).where(and(eq(dealLenders.dealId, dealId), eq(dealLenders.status, "borrower_approved")));
    if (!ready.length) throw new DomainError("NONE_APPROVED", "The borrower has not approved any lender yet");
    const teaser = await teaserFor(tx, dealId);
    const terms = (await tx.execute(sql`select value from config_versions where key = 'lenders.agreement_terms' and status = 'approved' and effective_from <= now() order by version desc limit 1`)).rows[0] as { value: { non_circumvention_months: number; grant_days: number } } | undefined;
    const months = terms?.value.non_circumvention_months ?? 24;
    const days = terms?.value.grant_days ?? 30;
    const now = new Date();
    for (const r of ready) {
      const body = ndaText({ lenderName: r.orgName, dealCode: deal.code, teaserSha: sha256(JSON.stringify(teaser)), months, at: now });
      await tx.update(dealLenders).set({ status: "teaser_sent", teaser, teaserSentAt: now, ndaBody: body, ndaSha256: sha256(body), grantDays: days, updatedAt: now }).where(eq(dealLenders.id, r.dl.id));
      await notifyOrg(tx, r.dl.lenderOrgId, `New opportunity ${deal.code}`, `${teaser.headline}. Open your portal to read the teaser and, if you are interested, sign the non-disclosure agreement to open the deal room.`);
    }
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.teasers_sent", entityType: "deal", entityId: dealId, after: { lenders: ready.map((r) => r.orgName), teaserSha: sha256(JSON.stringify(teaser)) } });
    return { sent: ready.length, teaser };
  });
}

/** Shares an accepted borrower document, or the approved memo as an information memorandum, into the deal room. */
export async function shareInRoom(ctx: RequestContext, input: { dealId: string; documentId?: string; memo?: boolean }) {
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    await dealState(tx, input.dealId);
    if (input.memo) {
      const a = await approvedMemoTx(tx, input.dealId);
      if (!a) throw new DomainError("NOT_APPROVED", "The deal has no approved credit memo");
      const [exists] = await tx.select({ id: dealRoomItems.id }).from(dealRoomItems).where(and(eq(dealRoomItems.dealId, input.dealId), eq(dealRoomItems.memoVersionId, a.m.id)));
      if (exists) throw new DomainError("ALREADY_SHARED", "This memo version is already in the deal room");
      const [i] = await tx.insert(dealRoomItems).values({ dealId: input.dealId, kind: "information_memorandum", title: `Information memorandum (memo version ${a.m.versionNo})`, memoVersionId: a.m.id, sharedBy: ctx.principal.userId }).returning();
      await writeAudit(tx, actorOf(ctx), { action: "deal_room.shared", entityType: "deal", entityId: input.dealId, after: { item: i!.title } });
      return i!;
    }
    const [doc] = await tx.select({ d: documents, v: documentVersions }).from(documents).innerJoin(documentVersions, and(eq(documentVersions.documentId, documents.id), eq(documentVersions.docVersion, documents.currentVersion))).where(eq(documents.id, input.documentId ?? ""));
    if (!doc || doc.d.dealId !== input.dealId) throw new DomainError("NOT_FOUND", "Document not found on this deal");
    if (doc.d.reviewStatus !== "accepted" || doc.v.scanStatus !== "clean") throw new DomainError("NOT_ACCEPTED", "Only accepted, virus-scanned documents can go into the deal room");
    const [i] = await tx.insert(dealRoomItems).values({ dealId: input.dealId, kind: "document", title: doc.d.title, storageKey: doc.v.storageKey, filename: doc.v.filename, contentType: doc.v.contentType, sha256: doc.v.sha256, sharedBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.shared", entityType: "deal", entityId: input.dealId, after: { item: i!.title, sha256: i!.sha256 } });
    return i!;
  });
}

/** Releases a borrower's answer to every lender on the deal. */
export async function releaseAnswer(ctx: RequestContext, questionId: string) {
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    const [q] = await tx.select().from(dealQuestions).where(eq(dealQuestions.id, questionId)).for("update");
    if (!q) throw new DomainError("NOT_FOUND", "Question not found");
    if (q.status !== "answered") throw new DomainError("NOT_ANSWERED", q.status === "released" ? "Already released" : "The borrower has not answered yet");
    await tx.update(dealQuestions).set({ status: "released", releasedBy: ctx.principal.userId, releasedAt: new Date() }).where(eq(dealQuestions.id, q.id));
    const inRoom = await tx.select({ org: dealLenders.lenderOrgId }).from(dealLenders).where(and(eq(dealLenders.dealId, q.dealId), eq(dealLenders.status, "nda_signed")));
    const [deal] = await tx.select({ code: deals.code }).from(deals).where(eq(deals.id, q.dealId));
    for (const l of inRoom) await notifyOrg(tx, l.org, `New answer in deal room ${deal!.code}`, "A question about the deal has been answered and the answer is in the deal room for every lender.");
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.answer_released", entityType: "deal", entityId: q.dealId, after: { questionId: q.id, lenders: inRoom.length } });
    return { released: true, lenders: inRoom.length };
  });
}

const allocSchema = z.object({ dealId: z.string().uuid(), allocations: z.array(z.object({ commitmentId: z.string().uuid(), amountRupees: z.union([z.string(), z.number()]) })).min(1) });

/** Allocates the loan across firm commitments; never more than a lender committed or than the loan. */
export async function allocate(ctx: RequestContext, raw: z.input<typeof allocSchema>) {
  const input = allocSchema.parse(raw);
  return act(ctx, "matching.manage", {}, async (tx) => {
    const { deal, state } = await dealState(tx, input.dealId);
    if (!["approved", "outreach", "lender_review"].includes(state)) {
      throw new DomainError("WRONG_STAGE", "Allocations can only change before the borrower accepts the term sheet");
    }
    const sheets = await tx.select({ id: termSheets.id, status: termSheets.status }).from(termSheets).where(eq(termSheets.dealId, input.dealId)).for("update");
    if (sheets.some((t) => t.status === "accepted")) throw new DomainError("TERM_SHEET_ACCEPTED", "The borrower has accepted the term sheet, so the allocations are fixed");
    const all = await tx.select().from(commitments).where(eq(commitments.dealId, input.dealId)).for("update");
    let total = 0n;
    const now = new Date();
    for (const a of input.allocations) {
      const c = all.find((x) => x.id === a.commitmentId);
      if (!c) throw new DomainError("NOT_FOUND", "Commitment not found on this deal");
      const amt = rupeesToPaise(a.amountRupees);
      if (amt < 0n) throw new DomainError("INVALID", "Allocations cannot be negative");
      if (amt > 0n && c.status !== "firm") throw new DomainError("NOT_FIRM", "Only firm commitments can be allocated");
      if (amt > c.amountPaise) throw new DomainError("OVER_COMMITMENT", "An allocation cannot be more than the lender committed");
      total += amt;
      await tx.update(commitments).set({ allocatedPaise: amt, allocatedBy: ctx.principal.userId, allocatedAt: now, updatedAt: now }).where(eq(commitments.id, c.id));
    }
    const others = all.filter((c) => !input.allocations.some((a) => a.commitmentId === c.id)).reduce((s, c) => s + (c.allocatedPaise ?? 0n), 0n);
    if (total + others > deal.amountPaise) throw new DomainError("OVER_LOAN", "Allocations add up to more than the loan");
    // A term sheet already sent shows the old shares; withdraw it so the borrower cannot accept out-of-date terms.
    const stale = sheets.filter((t) => t.status === "issued").map((t) => t.id);
    if (stale.length) await tx.update(termSheets).set({ status: "superseded" }).where(inArray(termSheets.id, stale));
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.allocated", entityType: "deal", entityId: input.dealId, after: { allocations: input.allocations.map((a) => ({ commitmentId: a.commitmentId, paise: String(rupeesToPaise(a.amountRupees)) })), totalPaise: String(total + others) } });
    return { totalPaise: String(total + others), loanPaise: String(deal.amountPaise) };
  });
}

/** Generates the term sheet from the allocations once they cover the whole loan. */
export async function issueTermSheet(ctx: RequestContext, dealId: string) {
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    const { deal } = await dealState(tx, dealId);
    const rows = await tx.select({ c: commitments, name: organizations.name }).from(commitments).innerJoin(organizations, eq(organizations.id, commitments.lenderOrgId)).where(and(eq(commitments.dealId, dealId), eq(commitments.status, "firm")));
    const alloc = rows.filter((r) => (r.c.allocatedPaise ?? 0n) > 0n);
    const total = alloc.reduce((s, r) => s + r.c.allocatedPaise!, 0n);
    if (total !== deal.amountPaise) throw new DomainError("NOT_FULLY_ALLOCATED", `Allocations cover ₹${crore(total)} crore of ₹${crore(deal.amountPaise)} crore`);
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`coalesce(max(version_no), 0)::int` }).from(termSheets).where(eq(termSheets.dealId, dealId));
    const allocations = alloc.map((r) => ({ lender: r.name, lenderOrgId: r.c.lenderOrgId, amountPaise: String(r.c.allocatedPaise), rateBps: r.c.rateBps, tenorMonths: r.c.tenorMonths, conditions: r.c.conditions }));
    // Lenders' terms that move outside what credit approved go back to credit first (role review CR-6).
    const drift = termsDrift(deal.tenorMonths, allocations);
    if (drift.length && deal.termsApprovalHash !== termsHash(allocations)) {
      throw new DomainError("TERMS_CHANGED", `Credit approved a ${deal.tenorMonths}-month tenor; ${drift.map((a) => `${a.lender} committed ${a.tenorMonths} months`).join(", ")}. A credit approver must sign off the changed terms first.`);
    }
    const body = [
      `Indicative term sheet ${deal.code}, version ${n + 1}`,
      `Facility: ${deal.loanType} of ₹${crore(deal.amountPaise)} crore${deal.tenorMonths ? ` over ${deal.tenorMonths} months` : ""}.`,
      "Lenders and shares:",
      ...allocations.map((a) => `- ${a.lender}: ₹${crore(a.amountPaise)} crore at ${a.rateBps / 100}% for ${a.tenorMonths} months${a.conditions ? `; conditions: ${a.conditions}` : ""}`),
      "Security, covenants and conditions follow each lender's sanction letter and the approved credit memo.",
      "Synthetic proof of concept; not a legal document.",
    ].join("\n");
    await tx.update(termSheets).set({ status: "superseded" }).where(and(eq(termSheets.dealId, dealId), eq(termSheets.status, "issued")));
    const [ts] = await tx.insert(termSheets).values({ dealId, versionNo: n + 1, body, sha256: sha256(body), allocations, issuedBy: ctx.principal.userId }).returning();
    const kfs = await issueKfsTx(tx, ts!.id);
    await notifyOrg(
      tx,
      deal.borrowerOrgId,
      `Term sheet for ${deal.code}`,
      kfs
        ? "The term sheet and its key fact statement (all-in annual rate, every charge, cooling-off period) are ready in the portal. Read and acknowledge the statement, then accept the term sheet."
        : "The term sheet is ready for you to read and accept in the portal.",
      "borrower_admin",
    );
    for (const a of allocations) await notifyOrg(tx, a.lenderOrgId, `Term sheet issued for ${deal.code}`, "The term sheet with the final allocation is in the deal room.");
    await writeAudit(tx, actorOf(ctx), { action: "term_sheet.issued", entityType: "deal", entityId: dealId, after: { version: ts!.versionNo, sha256: ts!.sha256, allocations } });
    return ts!;
  });
}

async function rematchTask(tx: Tx, dealId: string, why: string, by: string | null) {
  const { deal, state } = await dealState(tx, dealId);
  const firm = (await tx.select({ s: sql<string>`coalesce(sum(amount_paise), 0)::text` }).from(commitments).where(and(eq(commitments.dealId, dealId), eq(commitments.status, "firm"))))[0]!.s;
  const shortfall = deal.amountPaise - BigInt(firm);
  if (shortfall <= 0n) return null;
  const id = await addTask(tx, { orgId: await platformOrgId(tx), dealId, dealRef: deal.code, state, title: `Re-match for the shortfall of ₹${crore(shortfall)} crore (${why})`, role: "structuring_lead", key: "rematch", href: `/staff/deals/${dealId}/room`, hours: 48, createdBy: by });
  await notifyRole(tx, "structuring_lead", `Re-match needed on ${deal.code}`, `${why}. Firm commitments now leave a shortfall of ₹${crore(shortfall)} crore. Run matching again for lenders not yet on the deal.`);
  return id;
}

/** Staff take a lender off the deal (for example it went silent); its room access ends and re-matching starts. */
export async function dropLender(ctx: RequestContext, input: { dealLenderId: string; reason: string }) {
  if (input.reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Write a reason of at least 5 characters");
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    const [dl] = await tx.select().from(dealLenders).where(eq(dealLenders.id, input.dealLenderId)).for("update");
    if (!dl) throw new DomainError("NOT_FOUND", "Not on this deal");
    if (["declined", "dropped", "borrower_excluded"].includes(dl.status)) throw new DomainError("CLOSED", "This lender is already off the deal");
    await tx.update(dealLenders).set({ status: "dropped", declinedReason: input.reason, declinedAt: new Date(), updatedAt: new Date() }).where(eq(dealLenders.id, dl.id));
    await tx.update(commitments).set({ status: "withdrawn", allocatedPaise: null, updatedAt: new Date() }).where(and(eq(commitments.dealId, dl.dealId), eq(commitments.lenderId, dl.lenderId)));
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.lender_dropped", entityType: "deal", entityId: dl.dealId, after: { lenderId: dl.lenderId, reason: input.reason } });
    const task = await rematchTask(tx, dl.dealId, "a lender was dropped", ctx.principal.userId);
    return { rematchTaskId: task };
  });
}

/** Everything the staff deal room screen shows. */
export async function roomStaffView(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    const { deal, state } = await dealState(tx, dealId);
    const [run] = await tx.select().from(matchRuns).where(eq(matchRuns.dealId, dealId)).orderBy(desc(matchRuns.ranAt)).limit(1);
    const list = await tx.select({ dl: dealLenders, name: organizations.name }).from(dealLenders).innerJoin(organizations, eq(organizations.id, dealLenders.lenderOrgId)).where(eq(dealLenders.dealId, dealId)).orderBy(dealLenders.round, dealLenders.rank);
    const items = await tx.select().from(dealRoomItems).where(eq(dealRoomItems.dealId, dealId)).orderBy(desc(dealRoomItems.sharedAt));
    const views = await tx.select({ v: dealViews, who: authUser.email, org: organizations.name }).from(dealViews).innerJoin(organizations, eq(organizations.id, dealViews.lenderOrgId)).leftJoin(authUser, eq(authUser.id, dealViews.userId)).where(eq(dealViews.dealId, dealId)).orderBy(desc(dealViews.at)).limit(100);
    const questions = await tx.select({ q: dealQuestions, org: organizations.name }).from(dealQuestions).innerJoin(organizations, eq(organizations.id, dealQuestions.lenderOrgId)).where(eq(dealQuestions.dealId, dealId)).orderBy(desc(dealQuestions.createdAt));
    const commits = await tx.select({ c: commitments, name: organizations.name }).from(commitments).innerJoin(organizations, eq(organizations.id, commitments.lenderOrgId)).where(eq(commitments.dealId, dealId));
    const sheets = await tx.select().from(termSheets).where(eq(termSheets.dealId, dealId)).orderBy(desc(termSheets.versionNo));
    const docs = await tx.select({ id: documents.id, title: documents.title }).from(documents).where(and(eq(documents.dealId, dealId), eq(documents.reviewStatus, "accepted")));
    const approved = await approvedMemoTx(tx, dealId);
    const firm = commits.filter((c) => c.c.status === "firm").reduce((s, c) => s + c.c.amountPaise, 0n);
    const allocated = commits.reduce((s, c) => s + (c.c.allocatedPaise ?? 0n), 0n);
    return { deal, state, run: run ?? null, list, items, views, questions, commitments: commits, termSheets: sheets, documents: docs, approvedMemo: approved?.m ?? null, firmPaise: firm, allocatedPaise: allocated, shortfallPaise: deal.amountPaise - firm };
  });
}

// ---------------------------------------------------------------- borrower side

/** The borrower's lender lists, open questions and term sheets for its own deals (RLS limits every read). */
export async function borrowerDealRoom(ctx: RequestContext) {
  return read(ctx, "task.view", async (tx) => {
    const myDeals = await tx.select({ id: deals.id, code: deals.code, name: deals.name, amountPaise: deals.amountPaise }).from(deals).where(eq(deals.borrowerOrgId, ctx.principal.activeOrgId));
    const ids = myDeals.map((d) => d.id);
    if (!ids.length) return { deals: [], lenders: [], questions: [], termSheets: [], views: [], kfs: [] };
    const list = await tx.select({ dl: dealLenders, name: organizations.name }).from(dealLenders).leftJoin(organizations, eq(organizations.id, dealLenders.lenderOrgId)).where(inArray(dealLenders.dealId, ids)).orderBy(dealLenders.rank);
    const questions = await tx.select().from(dealQuestions).where(inArray(dealQuestions.dealId, ids)).orderBy(desc(dealQuestions.createdAt));
    const sheets = await tx.select().from(termSheets).where(and(inArray(termSheets.dealId, ids), ne(termSheets.status, "superseded"))).orderBy(desc(termSheets.versionNo));
    // Which lenders opened the room or downloaded files, and when (role review BOR-2). The deals are
    // the borrower's own (read above under its own access), so the log is read for those deals only.
    const views = await withTenant(SYSTEM_CONTEXT, (t) =>
      t
        .select({ dealId: dealViews.dealId, lender: organizations.name, action: dealViews.action, itemTitle: dealRoomItems.title, at: dealViews.at })
        .from(dealViews)
        .innerJoin(organizations, eq(organizations.id, dealViews.lenderOrgId))
        .leftJoin(dealRoomItems, eq(dealRoomItems.id, dealViews.itemId))
        .where(and(inArray(dealViews.dealId, ids), ne(dealViews.action, "view_teaser")))
        .orderBy(desc(dealViews.at))
        .limit(200),
    );
    const kfs = sheets.length ? await tx.select().from(keyFactStatements).where(inArray(keyFactStatements.termSheetId, sheets.map((t) => t.id))) : [];
    return { deals: myDeals, lenders: list, questions, termSheets: sheets, views, kfs };
  });
}

/** The borrower approves or excludes a proposed lender. */
export async function decideLender(ctx: RequestContext, input: { dealLenderId: string; decision: "approve" | "exclude"; note?: string }) {
  return act(ctx, "lender_list.approve", {}, async (tx) => {
    const [dl] = await tx.select().from(dealLenders).where(eq(dealLenders.id, input.dealLenderId)).for("update");
    if (!dl) throw new DomainError("NOT_FOUND", "Not found");
    if (dl.status !== "shortlisted") throw new DomainError("DECIDED", "You have already decided on this lender");
    const now = new Date();
    await tx.update(dealLenders).set({ status: input.decision === "approve" ? "borrower_approved" : "borrower_excluded", borrowerDecisionBy: ctx.principal.userId, borrowerDecisionAt: now, borrowerNote: input.note ?? null, updatedAt: now }).where(eq(dealLenders.id, dl.id));
    const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(dealLenders).where(and(eq(dealLenders.dealId, dl.dealId), eq(dealLenders.status, "shortlisted")));
    if (left!.n === 0) {
      await closeTasks(tx, { dealId: dl.dealId, key: `approve_lenders_r${dl.round}` }, ctx.principal.userId, "Borrower decided on every proposed lender");
      await notifyRole(tx, "structuring_lead", "Borrower decided on the lender list", "The borrower has approved or excluded every proposed lender. Teasers can go to the approved ones.");
    }
    await writeAudit(tx, actorOf(ctx), { action: `deal_room.borrower_${input.decision}`, entityType: "deal", entityId: dl.dealId, after: { lenderId: dl.lenderId, note: input.note ?? null } });
    return { ok: true };
  });
}

/** The borrower answers a lender question; staff release it to every lender. */
export async function answerQuestion(ctx: RequestContext, input: { questionId: string; answer: string }) {
  if (input.answer.trim().length < 3) throw new DomainError("INVALID", "Write an answer");
  return act(ctx, "question.answer", {}, async (tx) => {
    const [q] = await tx.select().from(dealQuestions).where(eq(dealQuestions.id, input.questionId)).for("update");
    if (!q) throw new DomainError("NOT_FOUND", "Question not found");
    if (q.status !== "open") throw new DomainError("ANSWERED", "This question is already answered");
    await tx.update(dealQuestions).set({ status: "answered", answer: input.answer.trim(), answeredBy: ctx.principal.userId, answeredAt: new Date() }).where(eq(dealQuestions.id, q.id));
    if (q.taskId) await closeTasks(tx, { dealId: q.dealId, id: q.taskId }, ctx.principal.userId, "Answered");
    await notifyRole(tx, "structuring_lead", "A lender question was answered", "Release the answer to every lender in the deal room.");
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.answered", entityType: "deal", entityId: q.dealId, after: { questionId: q.id } });
    return { ok: true };
  });
}

/** The borrower accepts the term sheet (mock e-sign: name, time, address and fingerprint recorded). */
export async function acceptTermSheet(ctx: RequestContext, input: { termSheetId: string; fullName: string; confirm: boolean }) {
  if (!input.confirm || input.fullName.trim().length < 3) throw new DomainError("INVALID", "Type your full name and tick the box to accept");
  return act(ctx, "term_sheet.accept", {}, async (tx) => {
    const [ts] = await tx.select().from(termSheets).where(eq(termSheets.id, input.termSheetId)).for("update");
    if (!ts) throw new DomainError("NOT_FOUND", "Term sheet not found");
    if (ts.status !== "issued") throw new DomainError("CLOSED", ts.status === "accepted" ? "Already accepted" : "A newer version replaced this term sheet");
    if (sha256(ts.body) !== ts.sha256) throw new DomainError("TAMPERED", "The term sheet text does not match its fingerprint");
    await kfsGateTx(tx, ts.id);
    await tx.update(termSheets).set({ status: "accepted", acceptedBy: ctx.principal.userId, acceptedName: input.fullName.trim(), acceptedAt: new Date(), acceptedIp: ctx.meta.ip ?? null }).where(eq(termSheets.id, ts.id));
    await notifyRole(tx, "structuring_lead", "Term sheet accepted", `The borrower accepted version ${ts.versionNo} of the term sheet. The deal can move to "Term sheet signed".`);
    const sig = await getESign().sign({ documentSha256: ts.sha256, signerName: input.fullName.trim(), signerUserId: ctx.principal.userId, ip: ctx.meta.ip ?? null });
    await writeAudit(tx, actorOf(ctx), { action: "term_sheet.accepted", entityType: "deal", entityId: ts.dealId, after: { version: ts.versionNo, sha256: ts.sha256, name: input.fullName.trim(), method: sig.method, signatureRef: sig.reference } });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- lender side

/** A lender's opportunities: the teaser until the NDA is signed, then the deal itself. */
export async function lenderOpportunities(ctx: RequestContext) {
  return read(ctx, "deal_room.view", async (tx) => {
    const rows = await tx.select().from(dealLenders).where(eq(dealLenders.lenderOrgId, ctx.principal.activeOrgId)).orderBy(desc(dealLenders.teaserSentAt));
    // Deals are readable only through RLS, which needs a live grant after the NDA.
    const visible = await tx.select({ id: deals.id, code: deals.code, name: deals.name }).from(deals);
    return rows.map((r) => ({ ...r, deal: visible.find((d) => d.id === r.dealId) ?? null }));
  });
}

/** The lender signs the NDA it was sent; a database trigger opens the deal room grant. */
export async function signNda(ctx: RequestContext, input: { dealLenderId: string; fullName: string; confirm: boolean }) {
  if (!input.confirm || input.fullName.trim().length < 3) throw new DomainError("INVALID", "Type your full name and tick the box to sign");
  return act(ctx, "nda.sign", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [dl] = await tx.select().from(dealLenders).where(eq(dealLenders.id, input.dealLenderId)).for("update");
    if (!dl || dl.lenderOrgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Opportunity not found");
    if (dl.status !== "teaser_sent") throw new DomainError("CLOSED", dl.status === "nda_signed" ? "Already signed" : "This opportunity is closed");
    if (!dl.ndaBody || sha256(dl.ndaBody) !== dl.ndaSha256) throw new DomainError("TAMPERED", "The agreement text does not match its fingerprint");
    const now = new Date();
    await tx.update(dealLenders).set({ status: "nda_signed", ndaSignedBy: ctx.principal.userId, ndaSignedName: input.fullName.trim(), ndaSignedAt: now, ndaSignedIp: ctx.meta.ip ?? null, updatedAt: now }).where(eq(dealLenders.id, dl.id));
    await notifyRole(tx, "structuring_lead", "A lender signed an NDA", `${input.fullName.trim()} signed the NDA; the lender now has deal room access.`);
    const sig = await getESign().sign({ documentSha256: dl.ndaSha256, signerName: input.fullName.trim(), signerUserId: ctx.principal.userId, ip: ctx.meta.ip ?? null });
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.nda_signed", entityType: "deal", entityId: dl.dealId, after: { sha256: dl.ndaSha256, name: input.fullName.trim(), method: sig.method, signatureRef: sig.reference } });
    return { ok: true, dealId: dl.dealId };
  });
}

/** The lender declines; its room access ends and staff are asked to re-match. */
export async function declineOpportunity(ctx: RequestContext, input: { dealLenderId: string; reason: string }) {
  if (input.reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Say briefly why you are declining");
  const out = await act(ctx, "commitment.make", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [dl] = await tx.select().from(dealLenders).where(eq(dealLenders.id, input.dealLenderId)).for("update");
    if (!dl || dl.lenderOrgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Opportunity not found");
    await tx.update(dealLenders).set({ status: "declined", declinedReason: input.reason.trim(), declinedAt: new Date(), updatedAt: new Date() }).where(eq(dealLenders.id, dl.id));
    await tx.update(commitments).set({ status: "withdrawn", updatedAt: new Date() }).where(and(eq(commitments.dealId, dl.dealId), eq(commitments.lenderOrgId, ctx.principal.activeOrgId)));
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.lender_declined", entityType: "deal", entityId: dl.dealId, after: { reason: input.reason.trim() } });
    return dl.dealId;
  });
  // Tasks belong to the arranger; open the re-match task as the platform.
  await withTenant(SYSTEM_CONTEXT, (tx) => rematchTask(tx, out, "a lender declined", null));
  return { ok: true };
}

async function lenderName(tx: Tx, orgId: string) {
  const [o] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  return o?.name ?? "lender";
}

/** The deal room for a lender with a live grant. Opening it is logged. */
export async function lenderDealRoom(ctx: RequestContext, dealId: string) {
  const room = await act(ctx, "deal_room.view", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId));
    if (!deal) throw new DomainError("NO_ACCESS", "Your organisation has no current access to this deal room");
    await tx.insert(dealViews).values({ dealId, lenderOrgId: ctx.principal.activeOrgId, userId: ctx.principal.userId, action: "open_room", ip: ctx.meta.ip ?? null });
    const items = await tx.select({ id: dealRoomItems.id, kind: dealRoomItems.kind, title: dealRoomItems.title, filename: dealRoomItems.filename, sharedAt: dealRoomItems.sharedAt }).from(dealRoomItems).where(eq(dealRoomItems.dealId, dealId));
    // A borrower's answer reaches lenders only after staff release it (the asking lender included).
    const questions = (await tx.select().from(dealQuestions).where(eq(dealQuestions.dealId, dealId)).orderBy(desc(dealQuestions.createdAt))).map((q) =>
      q.status === "released" ? q : { ...q, answer: null, answeredBy: null, answeredAt: null },
    );
    const [mine] = await tx.select().from(commitments).where(and(eq(commitments.dealId, dealId), eq(commitments.lenderOrgId, ctx.principal.activeOrgId)));
    const sheets = await tx.select().from(termSheets).where(and(eq(termSheets.dealId, dealId), ne(termSheets.status, "superseded"))).orderBy(desc(termSheets.versionNo));
    const [dl] = await tx.select().from(dealLenders).where(and(eq(dealLenders.dealId, dealId), eq(dealLenders.lenderOrgId, ctx.principal.activeOrgId)));
    const [grant] = await tx.execute(sql`select expires_at from deal_room_grants where deal_id = ${dealId} and lender_org_id = ${ctx.principal.activeOrgId} and revoked_at is null order by expires_at desc limit 1`).then((r) => r.rows as { expires_at: Date }[]);
    return { deal, items, questions, commitment: mine ?? null, termSheets: sheets, dealLender: dl ?? null, grantExpiresAt: grant?.expires_at ?? null };
  });
  // The lender may now see who the borrower is; the deal row above proves access.
  const borrower = await withTenant(SYSTEM_CONTEXT, async (tx) => (await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, room.deal.borrowerOrgId)))[0]?.name ?? "");
  return { ...room, borrower };
}

/**
 * The deal pack in a structured form (JSON) for a lender's own systems (role review LEN-2): terms,
 * key figures from the shared memorandum, the lender's commitment, term sheets, released answers
 * and the room's file list. Same access as the room; every export is logged like a download.
 */
export async function exportDealPack(ctx: RequestContext, dealId: string) {
  const room = await lenderDealRoom(ctx, dealId);
  await requireStepUp(ctx, "deal_room.view");
  const figures = await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [im] = await tx.select({ id: dealRoomItems.memoVersionId }).from(dealRoomItems).where(and(eq(dealRoomItems.dealId, dealId), eq(dealRoomItems.kind, "information_memorandum"))).orderBy(desc(dealRoomItems.sharedAt)).limit(1);
    if (!im?.id) return [];
    const [memo] = await tx.select({ figures: memoVersions.figures }).from(memoVersions).where(eq(memoVersions.id, im.id));
    return ((memo?.figures ?? []) as Figure[]).map((f) => ({ key: f.key, label: f.label, value: f.display, source: f.source }));
  });
  await act(ctx, "deal_room.view", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    await tx.insert(dealViews).values({ dealId, lenderOrgId: ctx.principal.activeOrgId, userId: ctx.principal.userId, action: "export", ip: ctx.meta.ip ?? null });
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.exported", entityType: "deal", entityId: dealId, after: { format: "json", version: 1 } });
  });
  const d = room.deal;
  return {
    format: "msme-syndication.deal-pack",
    version: 1,
    exportedAt: new Date().toISOString(),
    note: "Proof of concept: synthetic data only. Confidential under the NDA.",
    deal: { code: d.code, name: d.name, borrower: room.borrower, loanType: d.loanType, amountPaise: d.amountPaise.toString(), tenorMonths: d.tenorMonths ?? null },
    keyFigures: figures,
    commitment: room.commitment ? { status: room.commitment.status, amountPaise: room.commitment.amountPaise.toString(), rateBps: room.commitment.rateBps, tenorMonths: room.commitment.tenorMonths, allocatedPaise: room.commitment.allocatedPaise?.toString() ?? null } : null,
    termSheets: room.termSheets.map((t) => ({ version: t.versionNo, status: t.status, body: t.body, acceptedAt: t.acceptedAt })),
    questions: room.questions.filter((q) => q.answer).map((q) => ({ question: q.question, answer: q.answer, answeredAt: q.answeredAt })),
    files: room.items.map((i) => ({ title: i.title, kind: i.kind, filename: i.filename, sharedAt: i.sharedAt })),
  };
}

/**
 * Downloads a deal room item for a lender, logged. The information memorandum is generated in the
 * lender's own memo format with a watermark naming the lender, the user and the time on every page.
 */
export async function downloadRoomItem(ctx: RequestContext, itemId: string) {
  const got = await act(ctx, "deal_room.view", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [item] = await tx.select().from(dealRoomItems).where(eq(dealRoomItems.id, itemId));
    if (!item) throw new DomainError("NOT_FOUND", "Not found in your deal room");
    const [v] = await tx.insert(dealViews).values({ dealId: item.dealId, lenderOrgId: ctx.principal.activeOrgId, userId: ctx.principal.userId, itemId: item.id, action: "download", ip: ctx.meta.ip ?? null }).returning();
    const [me] = await tx.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, ctx.principal.userId));
    const [dl] = await tx.select({ lenderId: dealLenders.lenderId }).from(dealLenders).where(and(eq(dealLenders.dealId, item.dealId), eq(dealLenders.lenderOrgId, ctx.principal.activeOrgId)));
    return { item, viewId: v!.id, email: me?.email ?? "", lenderId: dl?.lenderId ?? null };
  });
  const { item } = got;
  if (item.kind === "document") {
    const bytes = await getStorage().get(item.storageKey!);
    return { bytes, filename: item.filename!, contentType: item.contentType! };
  }
  // Information memorandum, rendered fresh with the watermark.
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [memo] = await tx.select().from(memoVersions).where(eq(memoVersions.id, item.memoVersionId!));
    const [deal] = await tx.select().from(deals).where(eq(deals.id, item.dealId));
    const [borrower] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, deal!.borrowerOrgId));
    const lender = await lenderName(tx, ctx.principal.activeOrgId);
    const [profile] = got.lenderId ? await tx.select({ p: lenderProfileVersions.profile }).from(lenderProfileVersions).where(and(eq(lenderProfileVersions.lenderId, got.lenderId), eq(lenderProfileVersions.status, "active"))) : [];
    const format = (profile?.p as LenderProfile | undefined)?.formats.memo ?? "arranger_standard";
    const sections = renderMemo(memo!, format);
    const figs = memo!.figures as Figure[];
    const at = new Date().toISOString().slice(0, 16).replace("T", " ");
    const pdf = simplePdf(
      [
        { text: `Information memorandum: ${deal!.code} ${deal!.name}`, size: 16, bold: true },
        { text: `Borrower: ${borrower?.name ?? ""}. Prepared for ${lender}. Confidential under the NDA.`, size: 9, gapBefore: 4 },
        ...sections.flatMap((s) => [{ text: s.title, size: 12, bold: true, gapBefore: 10 }, { text: s.filled }]),
        { text: "Key figures", size: 12, bold: true, gapBefore: 10 },
        ...figs.map((f) => ({ text: `${f.label}: ${f.display}`, size: 9 })),
      ],
      { footer: `${lender} · ${got.email} · ${at} UTC · copy ${got.viewId.slice(0, 8)}` },
    );
    return { bytes: pdf, filename: `${deal!.code}-information-memorandum.pdf`, contentType: "application/pdf" };
  });
}

/** A lender asks a question; it becomes a task for the borrower. */
export async function askQuestion(ctx: RequestContext, input: { dealId: string; question: string }) {
  if (input.question.trim().length < 5) throw new DomainError("INVALID", "Write the question");
  const q = await act(ctx, "commitment.make", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [row] = await tx.insert(dealQuestions).values({ dealId: input.dealId, lenderOrgId: ctx.principal.activeOrgId, askedBy: ctx.principal.userId, question: input.question.trim() }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.question", entityType: "deal", entityId: input.dealId, after: { questionId: row!.id } });
    return row!;
  });
  // Route it to the borrower as a task (tasks are created by the platform).
  await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const { deal, state } = await dealState(tx, input.dealId);
    const taskId = await addTask(tx, { orgId: deal.borrowerOrgId, dealId: deal.id, dealRef: deal.code, state, title: `Answer a lender question: ${q.question.slice(0, 80)}`, role: "borrower_finance", key: `question_${q.id}`, href: "/borrower/lenders", hours: 72, createdBy: null });
    await tx.update(dealQuestions).set({ taskId }).where(eq(dealQuestions.id, q.id));
    await notifyOrg(tx, deal.borrowerOrgId, `A lender asked about ${deal.code}`, "A lender in the deal room asked a question. Answer it in the portal; the arranger shares the answer with every lender.");
  });
  return q;
}

const commitSchema = z.object({
  dealId: z.string().uuid(),
  amountRupees: z.union([z.string(), z.number()]),
  ratePct: z.coerce.number().min(0).max(50),
  tenorMonths: z.coerce.number().int().min(1).max(360),
  conditions: z.string().trim().max(2000).optional(),
  status: z.enum(["indicative", "firm", "withdrawn"]),
  /** Needed to withdraw a firm commitment; the borrower is told (role review LEN-3). */
  withdrawnReason: z.string().trim().max(1000).optional(),
});

/** A lender makes or changes its commitment. Once allocated it can no longer change it alone. */
export async function submitCommitment(ctx: RequestContext, raw: z.input<typeof commitSchema>) {
  const input = commitSchema.parse(raw);
  const amount = rupeesToPaise(input.amountRupees);
  if (amount <= 0n) throw new DomainError("INVALID", "Enter an amount");
  const out = await act(ctx, "commitment.make", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [deal] = await tx.select().from(deals).where(eq(deals.id, input.dealId));
    if (!deal) throw new DomainError("NO_ACCESS", "Your organisation has no current access to this deal room");
    if (amount > deal.amountPaise) throw new DomainError("OVER_LOAN", "A commitment cannot be more than the loan");
    const [dl] = await tx.select().from(dealLenders).where(and(eq(dealLenders.dealId, input.dealId), eq(dealLenders.lenderOrgId, ctx.principal.activeOrgId)));
    if (!dl || dl.status !== "nda_signed") throw new DomainError("NO_ACCESS", "Sign the NDA first");
    const [mine] = await tx.select().from(commitments).where(and(eq(commitments.dealId, input.dealId), eq(commitments.lenderId, dl.lenderId))).for("update");
    if (mine?.allocatedPaise != null && mine.allocatedPaise > 0n) throw new DomainError("ALLOCATED", "The arranger has allocated against this commitment; ask them to change it");
    const withdrawingFirm = input.status === "withdrawn" && mine?.status === "firm";
    if (withdrawingFirm && (input.withdrawnReason ?? "").length < 10) throw new DomainError("REASON_REQUIRED", "Say why you are withdrawing a firm commitment (at least 10 characters). The borrower and the arranger are told.");
    const values = { amountPaise: amount, rateBps: Math.round(input.ratePct * 100), tenorMonths: input.tenorMonths, conditions: input.conditions ?? null, status: input.status, withdrawnReason: input.status === "withdrawn" ? (input.withdrawnReason ?? null) : null, submittedBy: ctx.principal.userId, updatedAt: new Date() };
    if (mine) await tx.update(commitments).set(values).where(eq(commitments.id, mine.id));
    else await tx.insert(commitments).values({ dealId: input.dealId, lenderId: dl.lenderId, lenderOrgId: ctx.principal.activeOrgId, ...values });
    await notifyRole(tx, "structuring_lead", `Commitment on ${deal.code}`, `A lender marked its commitment ${input.status}: ₹${crore(amount)} crore at ${input.ratePct}%.${withdrawingFirm ? ` Reason: ${input.withdrawnReason}` : ""}`);

    await writeAudit(tx, actorOf(ctx), { action: "commitment.submitted", entityType: "deal", entityId: input.dealId, before: mine ? { amountPaise: String(mine.amountPaise), status: mine.status } : null, after: { amountPaise: String(amount), rateBps: values.rateBps, status: input.status } });
    return { dealId: deal.id, borrowerOrgId: deal.borrowerOrgId, code: deal.code, withdrawn: input.status === "withdrawn", withdrawingFirm };
  });
  // The borrower's users are outside the lender's view, so the notice is sent with the platform's access.
  if (out.withdrawingFirm) await withTenant(SYSTEM_CONTEXT, (tx) => notifyOrg(tx, out.borrowerOrgId, `A lender withdrew its commitment on ${out.code}`, `A lender withdrew its firm commitment. The reason it gave: ${input.withdrawnReason} Your arranger is looking for other lenders and will keep you informed.`));
  if (out.withdrawn) await withTenant(SYSTEM_CONTEXT, (tx) => rematchTask(tx, out.dealId, "a lender withdrew its commitment", null));
  return { ok: true };
}

// ---------------------------------------------------------------- stage gates

/** outreach → lender review needs at least one lender in the deal room. */
export async function outreachGateTx(tx: Tx, dealId: string) {
  const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(dealLenders).where(and(eq(dealLenders.dealId, dealId), eq(dealLenders.status, "nda_signed")));
  if (!n || n.n === 0) throw new DomainError("NO_LENDER_IN_ROOM", "No lender has signed the NDA yet");
}

/** lender review → term sheet signed needs a term sheet the borrower accepted. */
export async function termSheetGateTx(tx: Tx, dealId: string) {
  const [ts] = await tx.select({ id: termSheets.id }).from(termSheets).where(and(eq(termSheets.dealId, dealId), eq(termSheets.status, "accepted")));
  if (!ts) throw new DomainError("TERM_SHEET_NOT_ACCEPTED", "The borrower has not accepted a term sheet yet");
}

// ---- Changes after credit approval (role review CR-6) ----

type Allocation = { lender: string; lenderOrgId: string; amountPaise: string; rateBps: number; tenorMonths: number; conditions: string | null };

/** Allocations whose tenor differs from the tenor credit approved. */
export function termsDrift(approvedTenor: number | null, allocations: Allocation[]) {
  return approvedTenor ? allocations.filter((a) => a.tenorMonths !== approvedTenor) : [];
}

/** Fingerprint of the allocations credit signed off, so any later change needs a new sign-off. */
export function termsHash(allocations: Allocation[]) {
  const key = allocations.map((a) => [a.lenderOrgId, a.amountPaise, a.rateBps, a.tenorMonths]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return sha256(JSON.stringify(key));
}

async function currentAllocationsTx(tx: Tx, dealId: string): Promise<Allocation[]> {
  const rows = await tx.select({ c: commitments, name: organizations.name }).from(commitments).innerJoin(organizations, eq(organizations.id, commitments.lenderOrgId)).where(and(eq(commitments.dealId, dealId), eq(commitments.status, "firm")));
  return rows.filter((r) => (r.c.allocatedPaise ?? 0n) > 0n).map((r) => ({ lender: r.name, lenderOrgId: r.c.lenderOrgId, amountPaise: String(r.c.allocatedPaise), rateBps: r.c.rateBps, tenorMonths: r.c.tenorMonths, conditions: r.c.conditions }));
}

/** What the term sheet would change against the approved terms, for the deal room page. */
export async function termsChangeView(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    const { deal } = await dealState(tx, dealId);
    const allocations = await currentAllocationsTx(tx, dealId);
    const drift = termsDrift(deal.tenorMonths, allocations);
    return { approvedTenor: deal.tenorMonths, drift, signedOff: drift.length > 0 && deal.termsApprovalHash === termsHash(allocations), signedOffAt: deal.termsApprovedAt };
  });
}

/**
 * A credit approver signs off lender terms that differ from the approved tenor. Same rules as a
 * credit approval: within delegated limit, fresh second factor, never the deal's originator.
 */
export async function approveTermChanges(ctx: RequestContext, input: { dealId: string; note: string }) {
  if ((input.note ?? "").trim().length < 10) throw new DomainError("REASON_REQUIRED", "Say why the changed terms are acceptable, in at least 10 characters");
  return act(
    ctx,
    "memo.approve",
    async (tx) => {
      const { deal } = await dealState(tx, input.dealId);
      return { amountPaise: deal.amountPaise, preparedBy: await submittedBy(tx, input.dealId), memoAuthors: await memoAuthors(tx, input.dealId), originatedBy: deal.createdBy ?? deal.ownerUserId };
    },
    async (tx) => {
      const { deal } = await dealState(tx, input.dealId);
      const allocations = await currentAllocationsTx(tx, input.dealId);
      const drift = termsDrift(deal.tenorMonths, allocations);
      if (!drift.length) throw new DomainError("NOTHING_CHANGED", "The lenders' terms match the approved tenor; nothing to sign off");
      const hash = termsHash(allocations);
      await tx.update(deals).set({ termsApprovalHash: hash, termsApprovedBy: ctx.principal.userId, termsApprovedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(deals.id, deal.id));
      await writeAudit(tx, actorOf(ctx), { action: "credit.terms_change_approved", entityType: "deal", entityId: deal.id, after: { approvedTenor: deal.tenorMonths, drift: drift.map((a) => ({ lender: a.lender, tenorMonths: a.tenorMonths })), hash, note: input.note.trim() } });
      return { ok: true, drift: drift.length };
    },
  );
}
