import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import { DECLINE_REASONS, declineKey } from "../workflow/definition";
import { evaluate } from "@msme/authz";
import { attachments, authUser, committeeMeetings, committeeVotes, deals, memoDecisions, memoVersions, scores, tasks, workflowInstances, workflowTransitions, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, logStaffAccess, read, type RequestContext } from "../context";
import { notifyOrg } from "../crm/notify";
import { getStorage } from "../documents/storage";
import { MEMO_FORMATS } from "../lenders/profile-schema";
import { bestCover, dealFacts } from "../underwriting/service";
import { repaymentSchedule, scheduleByYear } from "../underwriting/schedule";
import { platformOrgId } from "../workflow/config";
import { buildFigures, changedFigures, DEFAULT_SECTIONS, figuresHash, fillText, findDeviations, FORMAT_SECTIONS, verifySections, type CreditPolicy, type Deviation, type Figure, type Section } from "./figures";
import { simplePdf } from "./pdf";
import { closeTimersTx } from "../workflow/sla";

async function cfg<T>(tx: Tx, key: string) {
  const v = await getEffectiveConfigTx(tx, key);
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === key)!.initial) as T;
}

export type CommitteeRules = { quorum: number; approvals_needed: number; decline_revisit_months: number };

/** The figures and policy deviations from the deal's data right now. */
export async function currentFiguresTx(tx: Tx, dealId: string) {
  const f = await dealFacts(tx, dealId);
  const [champ] = await tx.select().from(scores).where(and(eq(scores.dealId, dealId), eq(scores.role, "champion"))).orderBy(desc(scores.computedAt)).limit(1);
  const figures = buildFigures({
    amountPaise: f.deal.amountPaise, tenorMonths: f.deal.tenorMonths, loanType: f.deal.loanType, sector: f.deal.sector, ratios: f.ratios,
    securityCover: f.collaterals.length ? bestCover(f).cover : null, bureauScore: f.bureauScore, vintageYears: f.vintageYears, pillarAverage: f.pillarAverage,
    score: champ ? { total: champ.total, grade: champ.grade } : null, openRedFlags: f.openFlags.length, proposedRatePct: f.assumptions.proposed_rate_pct,
  });
  const policy = await cfg<CreditPolicy>(tx, "credit.policy");
  return { f, figures, deviations: findDeviations(figures, policy), policy };
}

async function latestMemoTx(tx: Tx, dealId: string) {
  const [m] = await tx.select().from(memoVersions).where(eq(memoVersions.dealId, dealId)).orderBy(desc(memoVersions.versionNo)).limit(1);
  return m ?? null;
}

/** The latest memo, checked again against today's data. */
async function currentMemoTx(tx: Tx, dealId: string) {
  const memo = await latestMemoTx(tx, dealId);
  if (!memo) return { memo: null, changes: [], stillValid: false };
  const { figures } = await currentFiguresTx(tx, dealId);
  const changes = changedFigures(memo.figures as Figure[], figures);
  return { memo, changes, stillValid: memo.verified && changes.length === 0 };
}

/** Who sent the deal for approval (the memo's preparer for separation of duties). */
export async function submittedBy(tx: Tx, dealId: string) {
  const [w] = await tx.select({ id: workflowInstances.id }).from(workflowInstances).where(and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, dealId)));
  const [t] = await tx.select({ actor: workflowTransitions.actorUserId }).from(workflowTransitions).where(and(eq(workflowTransitions.instanceId, w!.id), eq(workflowTransitions.toState, "in_approval"))).orderBy(desc(workflowTransitions.occurredAt)).limit(1);
  return t?.actor ?? null;
}

/** Everyone who saved a version of the deal's memo; none of them may approve it or vote on it (SOD-1). */
export async function memoAuthors(tx: Tx, dealId: string): Promise<string[]> {
  const rows = await tx.selectDistinct({ by: memoVersions.preparedBy }).from(memoVersions).where(eq(memoVersions.dealId, dealId));
  return rows.map((r) => r.by).filter((x): x is string => !!x);
}

const sectionsSchema = z.array(z.object({ key: z.string().min(1).max(40), title: z.string().trim().min(2).max(120), text: z.string().trim().max(8000) })).min(1).max(20);
const saveSchema = z.object({ dealId: z.string().uuid(), sections: sectionsSchema });

/**
 * Saves a new memo version. The figures are taken from the deal's data at this moment and the text
 * is checked against them. A verified version closes the "Draft the credit memo" task.
 */
export async function saveMemo(ctx: RequestContext, raw: z.input<typeof saveSchema>) {
  const input = saveSchema.parse(raw);
  return act(ctx, "memo.prepare", {}, async (tx) => {
    const [w] = await tx.select({ state: workflowInstances.state }).from(workflowInstances).where(and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, input.dealId)));
    if (!w) throw new DomainError("NOT_FOUND", "Deal not found");
    if (!["analysis", "diligence", "memo_draft"].includes(w.state)) throw new DomainError("WRONG_STAGE", "The memo can be written from analysis until it goes to approval");
    const { figures, deviations } = await currentFiguresTx(tx, input.dealId);
    const verification = verifySections(input.sections, figures);
    const prev = await latestMemoTx(tx, input.dealId);
    const [m] = await tx
      .insert(memoVersions)
      .values({ dealId: input.dealId, versionNo: (prev?.versionNo ?? 0) + 1, sections: input.sections, figures, deviations, figuresSha256: figuresHash(figures), verified: verification.ok, verification: { ...verification, checkedAt: new Date().toISOString() }, preparedBy: ctx.principal.userId })
      .returning();
    let closedTask = false;
    if (verification.ok && w.state === "memo_draft") {
      const now = new Date();
      const done = await tx
        .update(tasks)
        .set({ status: "done", completedAt: now, completedBy: ctx.principal.userId, completionNote: `Memo version ${m!.versionNo} verified`, updatedAt: now, updatedBy: ctx.principal.userId })
        .where(and(eq(tasks.dealId, input.dealId), eq(tasks.templateKey, "draft_memo"), eq(tasks.status, "open")))
        .returning({ id: tasks.id });
      await closeTimersTx(tx, done.map((t) => t.id), now);
      closedTask = done.length > 0;
    }
    await writeAudit(tx, actorOf(ctx), { action: "memo.saved", entityType: "deal", entityId: input.dealId, after: { version: m!.versionNo, verified: verification.ok, problems: verification.problems, deviations: deviations.map((d) => d.key) } });
    return { memo: m!, verification, closedTask };
  });
}

/** Gate for memo draft → in approval: a verified memo whose figures still match the data. No override. */
export async function memoSubmissionGateTx(tx: Tx, dealId: string) {
  const { memo, changes } = await currentMemoTx(tx, dealId);
  if (!memo) throw new DomainError("MEMO_MISSING", "Write and save the credit memo first");
  if (!memo.verified) throw new DomainError("MEMO_NOT_VERIFIED", `The latest memo did not pass its number check: ${(memo.verification as { problems: string[] }).problems.join("; ")}`);
  if (changes.length) throw new DomainError("MEMO_STALE", `The data changed after the memo was written (${changes.map((c) => `${c.label}: ${c.was} → ${c.now}`).join("; ")}). Save the memo again.`);
  return memo;
}

export type DecisionInput = { acknowledgeDeviations?: boolean; revisitOn?: string | null; reason?: string | null; declineCategory?: string | null };

function addMonths(months: number) {
  const d = new Date();
  d.setMonth(d.getMonth() + months);
  return d.toISOString().slice(0, 10);
}

async function memoPdf(tx: Tx, dealId: string, memo: typeof memoVersions.$inferSelect, decision: { by: string; via: string; at: Date; acknowledged: Deviation[]; note: string | null }) {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId));
  const figs = memo.figures as Figure[];
  const blocks = [
    { text: `Credit memo: ${deal!.code} ${deal!.name}`, size: 16, bold: true },
    { text: `Version ${memo.versionNo}. Approved ${decision.at.toISOString().slice(0, 16).replace("T", " ")} UTC by ${decision.by} (${decision.via === "committee" ? "credit committee" : "delegated authority"}).`, size: 9, gapBefore: 4 },
    { text: `Figures fingerprint ${memo.figuresSha256}`, size: 8 },
    ...(memo.sections as Section[]).flatMap((s) => [
      { text: s.title, size: 12, bold: true, gapBefore: 10 },
      { text: fillText(s.text, figs) },
    ]),
    { text: "Figures", size: 12, bold: true, gapBefore: 10 },
    ...figs.map((f) => ({ text: `${f.label}: ${f.display} (${f.source})`, size: 9 })),
    { text: "Deviations from credit policy, acknowledged by the approver", size: 12, bold: true, gapBefore: 10 },
    ...(decision.acknowledged.length ? decision.acknowledged.map((d) => ({ text: `- ${d.text}`, size: 9 })) : [{ text: "None", size: 9 }]),
    ...(decision.note ? [{ text: "Approver's note", size: 12, bold: true, gapBefore: 10 }, { text: decision.note }] : []),
  ];
  const bytes = simplePdf(blocks);
  const key = `memos/${dealId}/v${memo.versionNo}-${crypto.randomUUID()}.pdf`;
  const stored = await getStorage().put(key, bytes, { contentType: "application/pdf", writeOnce: true });
  const [a] = await tx
    .insert(attachments)
    .values({ orgId: await platformOrgId(tx), dealId, kind: "approved_memo", storageKey: key, filename: `${deal!.code}-credit-memo-v${memo.versionNo}.pdf`, contentType: "application/pdf", sizeBytes: bytes.byteLength, sha256: stored.sha256, scanStatus: "clean", uploadedBy: memo.preparedBy })
    .returning();
  return a!;
}

/**
 * Records the credit decision when a deal leaves "in approval" (called inside the move).
 * Approval needs the memo still current and every policy deviation acknowledged; it files the
 * approved memo as a write-once PDF. A decline sets a revisit date and tells the borrower.
 */
export async function recordDecisionTx(tx: Tx, ctx: RequestContext, deal: typeof deals.$inferSelect, to: string, input: DecisionInput, via: "delegated" | "committee" = "delegated") {
  const decision = to === "approved" ? "approve" : to === "declined" ? "decline" : "send_back";
  const { memo, changes } = await currentMemoTx(tx, deal.id);
  if (!memo) {
    if (decision === "approve") throw new DomainError("MEMO_MISSING", "There is no credit memo to approve");
    return null;
  }
  const deviations = memo.deviations as Deviation[];
  let pdfId: string | null = null;
  let revisitOn: string | null = null;
  if (decision === "approve") {
    if (changes.length) throw new DomainError("MEMO_STALE", `The data changed after the memo was written (${changes.map((c) => c.label).join(", ")}). Send it back to the analyst.`);
    if (deviations.length && !input.acknowledgeDeviations) throw new DomainError("DEVIATIONS_NOT_ACKNOWLEDGED", `Acknowledge the ${deviations.length} deviation(s) from credit policy before approving`);
    const [me] = await tx.select({ name: authUser.name }).from(authUser).where(eq(authUser.id, ctx.principal.userId));
    const pdf = await memoPdf(tx, deal.id, memo, { by: me?.name ?? "approver", via, at: new Date(), acknowledged: deviations, note: input.reason ?? null });
    pdfId = pdf.id;
  }
  if (decision === "decline") {
    const rules = await cfg<CommitteeRules>(tx, "credit.committee");
    revisitOn = input.revisitOn || addMonths(rules.decline_revisit_months);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(revisitOn) || revisitOn <= new Date().toISOString().slice(0, 10)) throw new DomainError("BAD_DATE", "Choose a revisit date in the future");
    await tx.update(deals).set({ revisitOn }).where(eq(deals.id, deal.id));
    await notifyOrg(
      tx,
      deal.borrowerOrgId,
      `Update on your application ${deal.code}`,
      `Thank you for applying through us. After reviewing ${deal.name}, we are not able to take it forward to lenders at this time. Reason: ${DECLINE_REASONS[declineKey(input.declineCategory)].label}. ${DECLINE_REASONS[declineKey(input.declineCategory)].advice} You are welcome to apply again from ${revisitOn}, and your relationship manager can talk you through what would help. If you disagree with this decision you can raise a complaint from the Complaints page.`,
    );
  }
  const [d] = await tx
    .insert(memoDecisions)
    .values({ dealId: deal.id, memoVersionId: memo.id, decision, via, deciderId: ctx.principal.userId, note: input.reason ?? null, acknowledgedDeviations: decision === "approve" ? deviations : [], revisitOn, pdfAttachmentId: pdfId })
    .returning();
  await writeAudit(tx, actorOf(ctx), { action: `memo.${decision}`, entityType: "deal", entityId: deal.id, after: { memoVersion: memo.versionNo, via, acknowledged: decision === "approve" ? deviations.map((x) => x.key) : [], revisitOn, pdfAttachmentId: pdfId } });
  return d!;
}

/** Whether a deal's amount needs the credit committee instead of one approver. */
export async function needsCommitteeTx(tx: Tx, amountPaise: bigint | string) {
  const limits = await cfg<{ committee_above: string }>(tx, "credit.doa_limits");
  return BigInt(amountPaise) > BigInt(limits.committee_above);
}

async function dealForCommittee(tx: Tx, dealId: string) {
  const [row] = await tx.select({ deal: deals, wf: workflowInstances }).from(deals).innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id))).where(eq(deals.id, dealId));
  if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
  return row;
}

async function voteFacts(tx: Tx, dealId: string) {
  const { deal } = await dealForCommittee(tx, dealId);
  return { amountPaise: deal.amountPaise, preparedBy: await submittedBy(tx, dealId), memoAuthors: await memoAuthors(tx, dealId), originatedBy: deal.createdBy ?? deal.ownerUserId };
}

/** Opens a committee meeting for a deal above the committee threshold, with the quorum fixed now. */
export async function openCommittee(ctx: RequestContext, dealId: string) {
  return act(ctx, "credit.vote", (tx) => voteFacts(tx, dealId), async (tx) => {
    const { deal, wf } = await dealForCommittee(tx, dealId);
    if (wf.state !== "in_approval") throw new DomainError("WRONG_STAGE", "The deal is not waiting for approval");
    if (!(await needsCommitteeTx(tx, deal.amountPaise))) throw new DomainError("NO_COMMITTEE", "This amount is within delegated limits, so one approver decides");
    const { memo, stillValid } = await currentMemoTx(tx, dealId);
    if (!memo || !stillValid) throw new DomainError("MEMO_STALE", "The memo is not current. Send it back to the analyst.");
    const [open] = await tx.select({ id: committeeMeetings.id }).from(committeeMeetings).where(and(eq(committeeMeetings.dealId, dealId), eq(committeeMeetings.status, "open")));
    if (open) throw new DomainError("ALREADY_OPEN", "A committee meeting is already open for this deal");
    const rules = await cfg<CommitteeRules>(tx, "credit.committee");
    const [m] = await tx.insert(committeeMeetings).values({ dealId, memoVersionId: memo.id, quorum: rules.quorum, approvalsNeeded: rules.approvals_needed, openedBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "committee.opened", entityType: "deal", entityId: dealId, after: { meetingId: m!.id, quorum: rules.quorum, approvalsNeeded: rules.approvals_needed, memoVersion: memo.versionNo } });
    return m!;
  });
}

const voteSchema = z.object({ meetingId: z.string().uuid(), vote: z.enum(["approve", "decline", "abstain"]), note: z.string().trim().max(2000).optional(), acknowledgeDeviations: z.boolean().optional() });

/**
 * One committee vote. The meeting decides once the quorum has voted: approved if enough members
 * approved, otherwise declined. The deal then moves as if one approver had decided.
 */
export async function castVote(ctx: RequestContext, raw: z.input<typeof voteSchema>, applyMove: (tx: Tx, ctx: RequestContext, dealId: string, to: "approved" | "declined", reason: string) => Promise<unknown>) {
  const input = voteSchema.parse(raw);
  const meeting = await read(ctx, "deal.view", async (tx) => (await tx.select().from(committeeMeetings).where(eq(committeeMeetings.id, input.meetingId)))[0]);
  if (!meeting) throw new DomainError("NOT_FOUND", "Meeting not found");
  return act(ctx, "credit.vote", (tx) => voteFacts(tx, meeting.dealId), async (tx) => {
    const [m] = await tx.select().from(committeeMeetings).where(eq(committeeMeetings.id, input.meetingId)).for("update");
    if (m!.status !== "open") throw new DomainError("CLOSED", "This meeting has already decided");
    const [memo] = await tx.select().from(memoVersions).where(eq(memoVersions.id, m!.memoVersionId));
    if (input.vote === "approve" && (memo!.deviations as Deviation[]).length && !input.acknowledgeDeviations) throw new DomainError("DEVIATIONS_NOT_ACKNOWLEDGED", "Acknowledge the deviations from credit policy before voting to approve");
    const [already] = await tx.select({ id: committeeVotes.id }).from(committeeVotes).where(and(eq(committeeVotes.meetingId, m!.id), eq(committeeVotes.voterId, ctx.principal.userId)));
    if (already) throw new DomainError("ALREADY_VOTED", "You have already voted in this meeting");
    await tx.insert(committeeVotes).values({ meetingId: m!.id, voterId: ctx.principal.userId, vote: input.vote, note: input.note ?? null });
    await writeAudit(tx, actorOf(ctx), { action: "committee.vote", entityType: "deal", entityId: m!.dealId, after: { meetingId: m!.id, vote: input.vote } });
    const votes = await tx.select().from(committeeVotes).where(eq(committeeVotes.meetingId, m!.id));
    const approvals = votes.filter((v) => v.vote === "approve").length;
    const declines = votes.filter((v) => v.vote === "decline").length;
    if (votes.length < m!.quorum) return { decided: false, approvals, declines, votes: votes.length };
    const outcome = approvals >= m!.approvalsNeeded ? "approve" : "decline";
    await tx.update(committeeMeetings).set({ status: "decided", outcome, decidedAt: new Date() }).where(eq(committeeMeetings.id, m!.id));
    await applyMove(tx, ctx, m!.dealId, outcome === "approve" ? "approved" : "declined", `Credit committee decision: ${approvals} approve, ${declines} decline, ${votes.length - approvals - declines} abstain`);
    return { decided: true, outcome, approvals, declines, votes: votes.length };
  });
}

/** Everything the memo page shows. */
export async function memoView(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    await logStaffAccess(tx, ctx, { dealId }, "deal.memo");
    const { deal, wf } = await dealForCommittee(tx, dealId);
    const { figures, deviations, policy } = await currentFiguresTx(tx, dealId);
    const versions = await tx.select({ v: memoVersions, by: authUser.name }).from(memoVersions).leftJoin(authUser, eq(authUser.id, memoVersions.preparedBy)).where(eq(memoVersions.dealId, dealId)).orderBy(desc(memoVersions.versionNo));
    const latest = versions[0]?.v ?? null;
    const changes = latest ? changedFigures(latest.figures as Figure[], figures) : [];
    const decisions = await tx.select({ d: memoDecisions, by: authUser.name }).from(memoDecisions).leftJoin(authUser, eq(authUser.id, memoDecisions.deciderId)).where(eq(memoDecisions.dealId, dealId)).orderBy(desc(memoDecisions.decidedAt));
    const meetings = await tx.select().from(committeeMeetings).where(eq(committeeMeetings.dealId, dealId)).orderBy(desc(committeeMeetings.createdAt));
    const meeting = meetings[0] ?? null;
    const votes = meeting ? await tx.select({ v: committeeVotes, by: authUser.name }).from(committeeVotes).leftJoin(authUser, eq(authUser.id, committeeVotes.voterId)).where(eq(committeeVotes.meetingId, meeting.id)) : [];
    const committee = await needsCommitteeTx(tx, deal.amountPaise);
    const facts = { amountPaise: deal.amountPaise, preparedBy: await submittedBy(tx, dealId), memoAuthors: await memoAuthors(tx, dealId), originatedBy: deal.createdBy ?? deal.ownerUserId };
    const canVote = evaluate(ctx.principal, "credit.vote", facts);
    const canApprove = evaluate(ctx.principal, "memo.approve", facts);
    // Repayment schedule at the underwriting rate assumption (role review CR-2).
    const assumptions = (await getEffectiveConfigTx(tx, "underwriting.assumptions"))?.value as { proposed_rate_pct?: number } | undefined;
    const rateBps = Math.round((assumptions?.proposed_rate_pct ?? 11) * 100);
    const schedule = deal.tenorMonths ? { rateBps, tenorMonths: deal.tenorMonths, years: scheduleByYear(repaymentSchedule({ amountPaise: deal.amountPaise, rateBps, tenorMonths: deal.tenorMonths }).rows) } : null;
    return {
      schedule,
      deal, state: wf.state, figures, deviations, policy, versions, latest, changes, decisions, meeting, votes, committee,
      canPrepare: evaluate(ctx.principal, "memo.prepare").allowed && ["analysis", "diligence", "memo_draft"].includes(wf.state),
      canVote: canVote.allowed || canVote.code === "STEP_UP_REQUIRED", canApprove: canApprove.allowed || canApprove.code === "STEP_UP_REQUIRED",
      approveRefusal: canApprove.allowed || canApprove.code === "STEP_UP_REQUIRED" ? null : canApprove.reason,
      templates: DEFAULT_SECTIONS, formats: MEMO_FORMATS,
    };
  });
}

/** A memo version laid out in one lender's format, with its figures filled in. */
export function renderMemo(memo: { sections: unknown; figures: unknown }, format: string) {
  const order = FORMAT_SECTIONS[format] ?? FORMAT_SECTIONS.arranger_standard!;
  const sections = memo.sections as Section[];
  const figs = memo.figures as Figure[];
  return order.map((k) => sections.find((s) => s.key === k)).filter((s): s is Section => Boolean(s)).map((s) => ({ ...s, filled: fillText(s.text, figs) }));
}
