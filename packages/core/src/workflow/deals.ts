import { aliasedTable, and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { evaluate, AuthzError, type ResourceFacts } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { authUser, deals, mandateLetters, memoVersions, organizations, slaTimers, tasks, workflowInstances, workflowTransitions, type Tx } from "@msme/db";
import { act, actorOf, DomainError, logDenial, logStaffAccess, read, type RequestContext } from "../context";
import { platformOrgId, workflowConfig } from "./config";
import { checklistStatusTx } from "../documents/service";
import { borrowerProfiles, persons } from "@msme/db";
import { DECLINE_REASONS, findTransition, isDealState, STATE_LABELS, TERMINAL_STATES, transitionsFrom, type DealState, type TransitionDef, declineKey } from "./definition";
import { castVote, memoSubmissionGateTx, needsCommitteeTx, recordDecisionTx } from "../memo/service";
import { outreachGateTx, termSheetGateTx } from "../dealroom/service";
import { closingGateTx } from "../finance/service";
import { notifyOrg } from "../crm/notify";

export const LOAN_TYPES = ["Term loan", "Working capital", "Machinery finance", "Supply chain finance", "Refinance"] as const;

const createSchema = z.object({
  name: z.string().trim().min(3).max(120),
  borrowerOrgId: z.string().uuid(),
  amountRupees: z.coerce.number().int("Whole rupees only").min(100_000, "At least ₹1,00,000").max(10_000_000_000, "At most ₹1,000 crore"),
  loanType: z.enum(LOAN_TYPES),
});

/** Creates tasks and SLA timers for a stage from configuration (SPEC 6.1). */
export async function createStageTasks(tx: Tx, deal: { id: string; code: string; borrowerOrgId: string }, state: DealState, actorId: string | null) {
  if (TERMINAL_STATES.includes(state)) return [];
  const cfg = await workflowConfig(tx);
  const templates = cfg.templates[state] ?? [];
  if (!templates.length) return [];
  const platform = await platformOrgId(tx);
  const now = Date.now();
  const rows = await tx
    .insert(tasks)
    .values(
      templates.map((t) => ({
        orgId: t.party === "borrower" ? deal.borrowerOrgId : platform,
        dealId: deal.id,
        dealRef: deal.code,
        workflowState: state,
        templateKey: t.key,
        title: t.title,
        assigneeRole: t.role,
        required: t.required,
        dueAt: new Date(now + cfg.hoursFor(state, t) * 3_600_000),
        createdBy: actorId,
      })),
    )
    .returning();
  await tx.insert(slaTimers).values(rows.map((r) => ({ taskId: r.id, orgId: r.orgId, dueAt: r.dueAt })));
  return rows;
}

/** Cancels a stage's open tasks when the deal leaves it (they no longer apply). */
async function cancelStageTasks(tx: Tx, dealId: string, state: string, actorId: string) {
  const cancelled = await tx
    .update(tasks)
    .set({ status: "cancelled", updatedAt: new Date(), updatedBy: actorId, completionNote: "The deal left this stage" })
    .where(and(eq(tasks.dealId, dealId), eq(tasks.workflowState, state), eq(tasks.status, "open")))
    .returning({ id: tasks.id });
  if (cancelled.length) {
    await tx
      .update(slaTimers)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(and(inArray(slaTimers.taskId, cancelled.map((c) => c.id)), eq(slaTimers.status, "running")));
  }
  return cancelled.length;
}

/** Creates a deal at the lead stage inside the caller's transaction (used by createDeal and lead conversion). */
export async function createDealTx(tx: Tx, ctx: RequestContext, input: z.output<typeof createSchema>, extra: { leadCode?: string } = {}) {
  const [borrower] = await tx.select().from(organizations).where(eq(organizations.id, input.borrowerOrgId));
  if (!borrower || borrower.type !== "borrower") throw new DomainError("BAD_BORROWER", "Choose a borrower organisation");
  if (borrower.status !== "active") throw new DomainError("BAD_BORROWER", "This borrower organisation is suspended");
  const r = await tx.execute<{ n: string }>(sql`select nextval('deal_code_seq')::text as n`);
  const code = `DL-${r.rows[0]!.n.padStart(4, "0")}`;
  const [deal] = await tx
    .insert(deals)
    .values({
      code,
      name: input.name,
      borrowerOrgId: borrower.id,
      ownerUserId: ctx.principal.userId,
      amountPaise: BigInt(input.amountRupees) * 100n,
      loanType: input.loanType,
      createdBy: ctx.principal.userId,
    })
    .returning();
  const [wf] = await tx.insert(workflowInstances).values({ entityId: deal!.id, orgId: borrower.id, state: "lead", createdBy: ctx.principal.userId }).returning();
  await tx.insert(workflowTransitions).values({ instanceId: wf!.id, fromState: null, toState: "lead", actorUserId: ctx.principal.userId, reason: extra.leadCode ? `Converted from lead ${extra.leadCode}` : "Deal created" });
  await writeAudit(tx, actorOf(ctx), {
    action: "deal.created",
    entityType: "deal",
    entityId: deal!.id,
    after: { code, name: deal!.name, borrowerOrgId: borrower.id, amountPaise: deal!.amountPaise, loanType: deal!.loanType, state: "lead", leadCode: extra.leadCode ?? null },
  });
  await createStageTasks(tx, deal!, "lead", ctx.principal.userId);
  return deal!;
}

export const dealInputSchema = createSchema;

export async function createDeal(ctx: RequestContext, raw: z.input<typeof createSchema>) {
  const input = createSchema.parse(raw);
  return act(ctx, "deal.create", {}, (tx) => createDealTx(tx, ctx, input));
}

const owner = aliasedTable(authUser, "owner");

export async function listDeals(ctx: RequestContext, filter: { state?: string } = {}) {
  return read(ctx, "deal.view", async (tx) => {
    const rows = await tx
      .select({
        id: deals.id,
        code: deals.code,
        name: deals.name,
        amountPaise: deals.amountPaise,
        loanType: deals.loanType,
        createdAt: deals.createdAt,
        borrower: organizations.name,
        owner: owner.name,
        state: workflowInstances.state,
        stateEnteredAt: workflowInstances.stateEnteredAt,
        openTasks: sql<number>`(select count(*)::int from tasks t where t.deal_id = ${deals.id} and t.status = 'open')`,
        overdueTasks: sql<number>`(select count(*)::int from tasks t where t.deal_id = ${deals.id} and t.status = 'open' and t.due_at < now())`,
      })
      .from(deals)
      .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
      .innerJoin(organizations, eq(organizations.id, deals.borrowerOrgId))
      .leftJoin(owner, eq(owner.id, deals.ownerUserId))
      .where(filter.state && isDealState(filter.state) ? eq(workflowInstances.state, filter.state) : sql`true`)
      .orderBy(desc(deals.createdAt))
      .limit(200);
    return rows;
  });
}

async function loadDealTx(tx: Tx, dealId: string, lock = false) {
  const q = tx
    .select({ deal: deals, wf: workflowInstances })
    .from(deals)
    .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
    .where(eq(deals.id, dealId));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
  return row;
}

/** Facts for the permission check of a move: amount for delegated limits; preparer and originator for SoD. */
async function factsFor(tx: Tx, deal: typeof deals.$inferSelect, wf: typeof workflowInstances.$inferSelect, def: TransitionDef): Promise<ResourceFacts> {
  if (def.permission !== "memo.approve") return {};
  const [submitted] = await tx
    .select({ actor: workflowTransitions.actorUserId })
    .from(workflowTransitions)
    .where(and(eq(workflowTransitions.instanceId, wf.id), eq(workflowTransitions.toState, "in_approval")))
    .orderBy(desc(workflowTransitions.occurredAt))
    .limit(1);
  // The originator is whoever created the deal; a later change of relationship manager does not move it.
  const authors = await tx.selectDistinct({ by: memoVersions.preparedBy }).from(memoVersions).where(eq(memoVersions.dealId, deal.id));
  return {
    amountPaise: deal.amountPaise,
    preparedBy: submitted?.actor ?? null,
    memoAuthors: authors.map((a) => a.by).filter((x): x is string => !!x),
    originatedBy: deal.createdBy ?? deal.ownerUserId,
  };
}

async function openRequiredTasks(tx: Tx, dealId: string, state: string) {
  return tx
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(and(eq(tasks.dealId, dealId), eq(tasks.workflowState, state), eq(tasks.status, "open"), eq(tasks.required, true)));
}

export async function getDeal(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    await logStaffAccess(tx, ctx, { dealId }, "deal.view");
    const { deal, wf } = await loadDealTx(tx, dealId);
    const [borrower] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, deal.borrowerOrgId));
    const [ownerRow] = await tx.select({ name: authUser.name }).from(authUser).where(eq(authUser.id, deal.ownerUserId));
    const actor = aliasedTable(authUser, "actor");
    const history = await tx
      .select({ t: workflowTransitions, actorName: actor.name })
      .from(workflowTransitions)
      .leftJoin(actor, eq(actor.id, workflowTransitions.actorUserId))
      .where(eq(workflowTransitions.instanceId, wf.id))
      .orderBy(desc(workflowTransitions.occurredAt));
    const assignee = aliasedTable(authUser, "assignee");
    const taskRows = await tx
      .select({ task: tasks, timer: slaTimers, org: organizations.name, assigneeName: assignee.name })
      .from(tasks)
      .leftJoin(slaTimers, eq(slaTimers.taskId, tasks.id))
      .innerJoin(organizations, eq(organizations.id, tasks.orgId))
      .leftJoin(assignee, eq(assignee.id, tasks.assigneeUserId))
      .where(eq(tasks.dealId, deal.id))
      .orderBy(asc(tasks.createdAt));
    const blocking = await openRequiredTasks(tx, deal.id, wf.state);
    const moves = await Promise.all(
      transitionsFrom(wf.state).map(async (def) => {
        const d = evaluate(ctx.principal, def.permission, await factsFor(tx, deal, wf, def));
        return {
          to: def.to as DealState,
          label: def.label,
          kind: def.kind,
          reasonRequired: def.reasonRequired,
          guarded: def.guarded,
          allowed: d.allowed || (!d.allowed && d.code === "STEP_UP_REQUIRED"),
          needsStepUp: !d.allowed && d.code === "STEP_UP_REQUIRED",
          refusal: d.allowed ? null : d.code === "STEP_UP_REQUIRED" ? null : d.reason,
        };
      }),
    );
    return { deal, wf, borrower: borrower?.name ?? "", owner: ownerRow?.name ?? "", history, tasks: taskRows, blocking, moves };
  });
}

const transitionSchema = z.object({
  dealId: z.string().uuid(),
  to: z.string(),
  reason: z.string().trim().max(1000).optional(),
  overrideReason: z.string().trim().max(1000).optional(),
  /** Approver confirms they have read the memo's deviations from credit policy. */
  acknowledgeDeviations: z.boolean().optional(),
  /** On a decline: when the borrower may apply again (defaults from config). */
  revisitOn: z.string().optional(),
  /** On a decline: the reason category the borrower is told, with what it can do (role review BOR-5). */
  declineCategory: z.string().optional(),
});



/**
 * Moves a deal to another stage (SPEC 6.1). Illegal moves are refused; the actor needs the
 * stage's permission (with delegated limits and SoD); forward moves wait for the stage's
 * required tasks unless someone allowed to override writes down why.
 */
export async function transitionDeal(ctx: RequestContext, raw: z.input<typeof transitionSchema>) {
  const input = transitionSchema.parse(raw);
  const current = await read(ctx, "deal.view", (tx) => loadDealTx(tx, input.dealId));
  const def = findTransition(current.wf.state, input.to);
  if (!def) {
    await logDenial(ctx, "deal.view", "ILLEGAL_TRANSITION", `${current.wf.state} → ${input.to}`, "WF-01");
    throw new DomainError("ILLEGAL_TRANSITION", `A deal cannot move from ${STATE_LABELS[current.wf.state as DealState] ?? current.wf.state} to ${isDealState(input.to) ? STATE_LABELS[input.to] : input.to}`);
  }
  if (def.reasonRequired && (input.reason ?? "").length < 5) throw new DomainError("REASON_REQUIRED", "Write a reason of at least 5 characters");

  return act(
    ctx,
    def.permission,
    async (tx) => factsFor(tx, current.deal, current.wf, def),
    async (tx) => {
      const { deal, wf } = await loadDealTx(tx, input.dealId, true);
      if (wf.state !== current.wf.state) throw new DomainError("STALE", "The deal moved while you were looking at it. Reload the page and try again.");
      if (def.to === "mandated") {
        const [signed] = await tx
          .select({ id: mandateLetters.id })
          .from(mandateLetters)
          .where(and(eq(mandateLetters.dealId, deal.id), eq(mandateLetters.status, "signed")))
          .limit(1);
        // A legal document: no override.
        if (!signed) throw new DomainError("MANDATE_NOT_SIGNED", "The borrower has not signed a mandate letter yet");
      }
      if (wf.state === "onboarding" && def.to === "analysis") {
        // Onboarding ends only with the document checklist accepted and identity checks passed. No override.
        const gaps = await onboardingGaps(tx, deal.id, deal.borrowerOrgId);
        if (gaps.length) throw new DomainError("ONBOARDING_INCOMPLETE", `Onboarding is not finished: ${gaps.join("; ")}`);
      }
      // Approval waits for a verified memo that still matches the data. No override.
      if (wf.state === "memo_draft" && def.to === "in_approval") await memoSubmissionGateTx(tx, deal.id);
      // Lender review needs a lender in the deal room; the term sheet stage needs the borrower's acceptance. No override.
      if (wf.state === "outreach" && def.to === "lender_review") await outreachGateTx(tx, deal.id);
      if (wf.state === "lender_review" && def.to === "term_sheet_signed") await termSheetGateTx(tx, deal.id);
      // Disbursed needs every closing condition closed and every lender's confirmation. No override.
      if (wf.state === "closing" && def.to === "disbursed") await closingGateTx(tx, deal.id);
      let override: string | null = null;
      let failures: { id: string; title: string }[] = [];
      if (def.guarded) {
        failures = await openRequiredTasks(tx, deal.id, wf.state);
        if (failures.length) {
          if (!input.overrideReason || input.overrideReason.length < 10) {
            throw new DomainError("GUARD_FAILED", `Finish these tasks first: ${failures.map((f) => f.title).join("; ")}`);
          }
          const d = evaluate(ctx.principal, "workflow.override");
          if (!d.allowed) {
            await logDenial(ctx, "workflow.override", d.code, d.reason);
            throw new AuthzError(d.code, d.code === "STEP_UP_REQUIRED" ? d.reason : "Your role cannot override a stage rule", "workflow.override");
          }
          override = input.overrideReason;
        }
      }
      if (wf.state === "in_approval") {
        if (def.to === "approved" && (await needsCommitteeTx(tx, deal.amountPaise))) throw new DomainError("COMMITTEE_REQUIRED", "This amount needs a credit committee decision");
        await recordDecisionTx(tx, ctx, deal, def.to, { acknowledgeDeviations: input.acknowledgeDeviations, revisitOn: input.revisitOn, reason: input.reason, declineCategory: input.declineCategory });
      }
      return applyDealMoveTx(tx, ctx, deal, wf, def, { reason: input.reason ?? null, override, failures, declineCategory: input.declineCategory });
    },
  );
}

/** Applies a checked move: closes the stage's tasks, moves the deal, logs it and opens the next stage's tasks. */
export async function applyDealMoveTx(
  tx: Tx,
  ctx: RequestContext,
  deal: typeof deals.$inferSelect,
  wf: typeof workflowInstances.$inferSelect,
  def: TransitionDef,
  opts: { reason: string | null; override: string | null; failures: { id: string; title: string }[]; declineCategory?: string },
) {
      const { override, failures } = opts;
      const input = { reason: opts.reason };
      const cancelled = await cancelStageTasks(tx, deal.id, wf.state, ctx.principal.userId);
      const [moved] = await tx
        .update(workflowInstances)
        .set({ state: def.to, stateEnteredAt: new Date(), version: wf.version + 1, updatedAt: new Date(), updatedBy: ctx.principal.userId })
        .where(and(eq(workflowInstances.id, wf.id), eq(workflowInstances.version, wf.version)))
        .returning();
      if (!moved) throw new DomainError("STALE", "The deal moved while you were looking at it. Reload the page and try again.");
      const [tr] = await tx
        .insert(workflowTransitions)
        .values({
          instanceId: wf.id,
          fromState: wf.state,
          toState: def.to,
          actorUserId: ctx.principal.userId,
          reason: input.reason || null,
          overrideReason: override,
          guardFailures: override ? failures : null,
        })
        .returning();
      await writeAudit(tx, actorOf(ctx), {
        action: override ? "deal.transition_overridden" : "deal.transition",
        entityType: "deal",
        entityId: deal.id,
        before: { state: wf.state },
        after: { state: def.to, kind: def.kind, reason: input.reason ?? null, overrideReason: override, skippedTasks: override ? failures.map((f) => f.title) : [], cancelledTasks: cancelled, transitionId: tr!.id },
      });
      // A credit decline already tells the borrower, with the revisit date, from the decision record.
      if (def.to === "declined" && wf.state !== "in_approval") {
        // The borrower is told in words it can act on; the staff's own note stays internal.
        const key = declineKey(opts.declineCategory);
        const r = DECLINE_REASONS[key];
        await notifyOrg(tx, deal.borrowerOrgId, `Your application ${deal.code} was not taken forward`, `We are not able to take ${deal.name} forward. Reason: ${r.label}. ${r.advice} If you disagree with this decision you can raise a complaint from the Complaints page.`);
        await writeAudit(tx, actorOf(ctx), { action: "deal.decline_notified", entityType: "deal", entityId: deal.id, after: { category: key } });
      }
      const created = await createStageTasks(tx, deal, def.to, ctx.principal.userId);
      return { from: wf.state as DealState, to: def.to, override: Boolean(override), tasksCreated: created.length };
}

/** A committee vote; when the meeting decides, the deal moves on the committee's authority. */
export async function voteInCommittee(ctx: RequestContext, input: Parameters<typeof castVote>[1]) {
  return castVote(ctx, input, async (tx, c, dealId, to, reason) => {
    const { deal, wf } = await loadDealTx(tx, dealId, true);
    const def = findTransition(wf.state, to);
    if (!def) throw new DomainError("ILLEGAL_TRANSITION", "The deal is no longer waiting for approval");
    await recordDecisionTx(tx, c, deal, to, { acknowledgeDeviations: true, reason }, "committee");
    return applyDealMoveTx(tx, c, deal, wf, def, { reason, override: null, failures: [] });
  });
}

export async function listBorrowerOrgs(ctx: RequestContext) {
  return read(ctx, "deal.create", (tx) =>
    tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(and(eq(organizations.type, "borrower"), eq(organizations.status, "active"))).orderBy(asc(organizations.name)),
  );
}

/** What still stands between a deal and analysis: missing documents and identity checks. */
export async function onboardingGaps(tx: Tx, dealId: string, borrowerOrgId: string) {
  const gaps: string[] = [];
  const docs = await checklistStatusTx(tx, dealId);
  if (docs.missing.length) gaps.push(`${docs.missing.length} required document(s) not yet accepted`);
  const [profile] = await tx.select({ kyb: borrowerProfiles.kybStatus }).from(borrowerProfiles).where(eq(borrowerProfiles.orgId, borrowerOrgId));
  if (profile?.kyb !== "verified") gaps.push("company KYB not verified");
  const people = await tx.select({ kyc: persons.kycStatus, promoter: persons.isPromoter, director: persons.isDirector }).from(persons).where(eq(persons.orgId, borrowerOrgId));
  const keyPeople = people.filter((p) => p.promoter || p.director);
  if (keyPeople.length === 0) gaps.push("no promoters or directors listed");
  else if (keyPeople.some((p) => p.kyc !== "verified")) gaps.push("KYC not verified for every promoter and director");
  return gaps;
}

// ---- Change of relationship manager (role review OPS-2) ----

const ownerSchema = z.object({ dealId: z.string().uuid(), toUserId: z.string().uuid(), reason: z.string().trim().min(5, "Give a reason of at least 5 characters").max(500) });

/** Moves a deal to another relationship manager, with a reason. The originator (for SoD rule 2) does not change. */
export async function changeDealOwner(ctx: RequestContext, raw: z.input<typeof ownerSchema>) {
  const input = ownerSchema.parse(raw);
  return act(ctx, "deal.reassign", {}, async (tx) => {
    const [deal] = await tx.select().from(deals).where(eq(deals.id, input.dealId)).for("update");
    if (!deal) throw new DomainError("NOT_FOUND", "Deal not found");
    if (deal.ownerUserId === input.toUserId) throw new DomainError("INVALID", "That person already owns this deal");
    const rm = await tx.execute(sql`select 1 from memberships m join organizations o on o.id = m.org_id join auth_user u on u.id = m.user_id where m.user_id = ${input.toUserId} and m.role_key in ('relationship_manager', 'sales_head') and m.status = 'active' and (m.expires_at is null or m.expires_at > now()) and o.type = 'platform' and u.status = 'active' limit 1`);
    if (!rm.rows.length) throw new DomainError("WRONG_ROLE", "Choose an active relationship manager");
    await tx.update(deals).set({ ownerUserId: input.toUserId, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(deals.id, deal.id));
    await writeAudit(tx, actorOf(ctx), { action: "deal.owner_changed", entityType: "deal", entityId: deal.id, before: { ownerUserId: deal.ownerUserId }, after: { ownerUserId: input.toUserId, reason: input.reason } });
    return { ok: true };
  });
}

/** Active relationship managers, for choosing a deal's new owner. */
export async function listRelationshipManagers(ctx: RequestContext) {
  return read(ctx, "deal.reassign", async (tx) =>
    (await tx.execute(sql`select distinct u.id, u.name from memberships m join auth_user u on u.id = m.user_id join organizations o on o.id = m.org_id where m.role_key in ('relationship_manager', 'sales_head') and m.status = 'active' and (m.expires_at is null or m.expires_at > now()) and o.type = 'platform' and u.status = 'active' order by u.name`)).rows as { id: string; name: string }[],
  );
}
