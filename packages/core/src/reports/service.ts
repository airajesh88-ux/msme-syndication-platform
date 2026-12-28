import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { verifyAuditChain, writeAudit } from "@msme/audit";
import { dataAccessEvents, exceptions, grievances, jobRuns, memoDecisions, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, requireStepUp, actorOf, DomainError, type RequestContext } from "../context";
import { computeKris } from "../controls/kri";
import { TERMINAL_STATES } from "../workflow/definition";

const initial = <T>(key: string) => CONFIG_ITEMS.find((c) => c.key === key)!.initial as T;
const OPEN_STAGES_SQL = sql.raw(`(${[...TERMINAL_STATES, "disbursed", "monitoring", "renewal_due"].map((s) => `'${s}'`).join(",")})`);

/** Expected fees from the open pipeline: amount × arrangement fee × the stage's likelihood of closing (CEO-1). */
export async function feeForecastTx(tx: Tx) {
  const fees = ((await getEffectiveConfigTx(tx, "fees.schedule"))?.value ?? initial("fees.schedule")) as { arrangement_fee_bps: number };
  const likelihood = { ...initial<Record<string, number>>("mis.stage_likelihood"), ...(((await getEffectiveConfigTx(tx, "mis.stage_likelihood"))?.value ?? {}) as Record<string, number>) };
  const rows = (await tx.execute(sql`select w.state, count(*)::int as deals, coalesce(sum(d.amount_paise), 0)::text as amount from deals d join workflow_instances w on w.entity_type = 'deal' and w.entity_id = d.id where w.state not in ${OPEN_STAGES_SQL} group by w.state`)).rows as { state: string; deals: number; amount: string }[];
  const byStage = rows.map((r) => {
    const pct = likelihood[r.state] ?? 0;
    // Whole paise: amount × bps / 10,000 × pct / 100, rounded down.
    const expected = (BigInt(r.amount) * BigInt(fees.arrangement_fee_bps) * BigInt(pct)) / 1_000_000n;
    return { state: r.state, deals: r.deals, amountPaise: BigInt(r.amount), likelihoodPct: pct, expectedFeePaise: expected };
  });
  return { feeBps: fees.arrangement_fee_bps, byStage, totalExpectedFeePaise: byStage.reduce((t, s) => t + s.expectedFeePaise, 0n) };
}

/** Leads, conversions and fees by where the lead came from: direct, or each referral partner (CEO-3). */
export async function byChannelTx(tx: Tx) {
  const rows = (await tx.execute(sql`select coalesce(o.name, 'Direct') as channel, count(l.id)::int as leads,
      count(l.id) filter (where l.status = 'converted')::int as converted,
      coalesce(sum((select coalesce(sum(i.base_paise), 0) from invoices i where i.deal_id = l.deal_id and i.status <> 'cancelled')), 0)::text as fees
    from leads l left join organizations o on o.id = l.partner_org_id group by 1 order by 2 desc`)).rows as { channel: string; leads: number; converted: number; fees: string }[];
  return rows.map((r) => ({ channel: r.channel, leads: r.leads, converted: r.converted, conversionPct: r.leads ? Math.floor((r.converted * 100) / r.leads) : 0, feesPaise: BigInt(r.fees) }));
}

/** How much placement and fee depends on each lender; a deal's fee is shared in proportion to what each lender disbursed (CEO-4). */
export async function byLenderTx(tx: Tx) {
  const rows = (await tx.execute(sql`select o.name as lender, x.deal_id, x.amount::text as amount, t.total::text as total,
      coalesce((select sum(i.base_paise) from invoices i where i.deal_id = x.deal_id and i.status <> 'cancelled'), 0)::text as fee
    from (select lender_org_id, deal_id, sum(amount_paise) as amount from disbursements group by 1, 2) x
    join (select deal_id, sum(amount_paise) as total from disbursements group by 1) t on t.deal_id = x.deal_id
    join organizations o on o.id = x.lender_org_id`)).rows as { lender: string; deal_id: string; amount: string; total: string; fee: string }[];
  const by = new Map<string, { lender: string; deals: number; placedPaise: bigint; feeSharePaise: bigint }>();
  for (const r of rows) {
    const e = by.get(r.lender) ?? { lender: r.lender, deals: 0, placedPaise: 0n, feeSharePaise: 0n };
    e.deals++;
    e.placedPaise += BigInt(r.amount);
    e.feeSharePaise += BigInt(r.total) > 0n ? (BigInt(r.fee) * BigInt(r.amount)) / BigInt(r.total) : 0n;
    by.set(r.lender, e);
  }
  const total = [...by.values()].reduce((t, e) => t + e.placedPaise, 0n);
  return [...by.values()].sort((a, b) => (b.placedPaise > a.placedPaise ? 1 : -1)).map((e) => ({ ...e, sharePct: total > 0n ? Number((e.placedPaise * 100n) / total) : 0 }));
}

/** Pipeline, conversion and fees per relationship manager (SALES-2). */
export async function byRmTx(tx: Tx) {
  const rows = (await tx.execute(sql`select coalesce(u.name, 'Unassigned') as rm, count(d.id)::int as deals,
      coalesce(sum(d.amount_paise) filter (where w.state not in ${OPEN_STAGES_SQL}), 0)::text as pipeline,
      count(d.id) filter (where exists (select 1 from workflow_transitions t where t.instance_id = w.id and t.to_state = 'approved'))::int as approved,
      count(d.id) filter (where exists (select 1 from workflow_transitions t where t.instance_id = w.id and t.to_state = 'disbursed'))::int as disbursed,
      coalesce(sum((select coalesce(sum(i.base_paise), 0) from invoices i where i.deal_id = d.id and i.status <> 'cancelled')), 0)::text as fees
    from deals d join workflow_instances w on w.entity_type = 'deal' and w.entity_id = d.id left join auth_user u on u.id = d.owner_user_id
    group by 1 order by 2 desc`)).rows as { rm: string; deals: number; pipeline: string; approved: number; disbursed: number; fees: string }[];
  return rows.map((r) => ({ rm: r.rm, deals: r.deals, pipelinePaise: BigInt(r.pipeline), approved: r.approved, disbursed: r.disbursed, feesPaise: BigInt(r.fees) }));
}

const rupees = (p: bigint) => `Rs ${(p / 100n).toLocaleString("en-IN")}`;

/** A dated board pack: pipeline, forecast, fees, portfolio, risk indicators, exceptions and incidents (CEO-2). */
export async function boardPack(ctx: RequestContext) {
  await requireStepUp(ctx, "mis.view");
  return act(ctx, "mis.view", {}, async (tx) => {
    const asOf = new Date();
    const d30 = new Date(asOf.getTime() - 30 * 86_400_000);
    const pipeline = (await tx.execute(sql`select w.state, count(*)::int as deals, coalesce(sum(d.amount_paise), 0)::text as amount from deals d join workflow_instances w on w.entity_type = 'deal' and w.entity_id = d.id group by 1 order by 1`)).rows as { state: string; deals: number; amount: string }[];
    const forecast = await feeForecastTx(tx);
    const [fees] = (await tx.execute(sql`select coalesce(sum(total_paise), 0)::text as invoiced, coalesce((select sum(amount_paise) from receipts), 0)::text as received from invoices where status <> 'cancelled'`)).rows as { invoiced: string; received: string }[];
    const kris = await computeKris(tx, asOf);
    const openEx = (await tx.execute(sql`select severity, count(*)::int as n from exceptions where status = 'open' group by 1`)).rows as { severity: string; n: number }[];
    const failedJobs = await tx.select({ job: jobRuns.job, at: jobRuns.startedAt, error: jobRuns.error }).from(jobRuns).where(and(eq(jobRuns.status, "failed"), gte(jobRuns.startedAt, d30))).orderBy(desc(jobRuns.startedAt)).limit(20);
    const critical = await tx.select({ title: exceptions.title, at: exceptions.raisedAt }).from(exceptions).where(and(eq(exceptions.severity, "critical"), gte(exceptions.raisedAt, d30))).orderBy(desc(exceptions.raisedAt)).limit(20);
    const lenders = await byLenderTx(tx);
    const channels = await byChannelTx(tx);
    const lines = [
      `# Board pack, ${asOf.toISOString().slice(0, 10)}`,
      "",
      "Proof of concept: synthetic data only.",
      "",
      "## Pipeline",
      ...pipeline.map((p) => `- ${p.state}: ${p.deals} deal(s), ${rupees(BigInt(p.amount))}`),
      "",
      `## Expected fees from the open pipeline: ${rupees(forecast.totalExpectedFeePaise)}`,
      `Arrangement fee ${forecast.feeBps} basis points; stage likelihoods are placeholders until set from the business's own history.`,
      "",
      `## Fees: invoiced ${rupees(BigInt(fees!.invoiced))}, received ${rupees(BigInt(fees!.received))}`,
      "",
      "## Lender concentration",
      ...(lenders.length ? lenders.map((l) => `- ${l.lender}: ${l.sharePct}% of placement, ${rupees(l.placedPaise)}, fee share ${rupees(l.feeSharePaise)}`) : ["- No disbursements yet."]),
      "",
      "## Channels",
      ...channels.map((c) => `- ${c.channel}: ${c.leads} lead(s), ${c.conversionPct}% converted, fees ${rupees(c.feesPaise)}`),
      "",
      "## Key risk indicators",
      ...kris.map((k) => `- ${k.label}: ${k.value} (${k.rag})`),
      "",
      `## Open exceptions: ${openEx.map((e) => `${e.n} ${e.severity}`).join(", ") || "none"}`,
      "",
      "## Incidents in the last 30 days",
      ...(failedJobs.length || critical.length ? [...failedJobs.map((j) => `- Job ${j.job} failed on ${j.at.toISOString().slice(0, 10)}`), ...critical.map((c) => `- ${c.title} (${c.at.toISOString().slice(0, 10)})`)] : ["- None recorded."]),
      "",
    ];
    await writeAudit(tx, actorOf(ctx), { action: "mis.board_pack_generated", entityType: "report", entityId: null, after: { asOf: asOf.toISOString() } });
    return { asOf, pipeline, forecast, kris, lenders, channels, markdown: lines.join("\n") };
  });
}

/**
 * A dated, read-only extract for an inspection (REG-5): credit decisions, complaints, exceptions, staff
 * access to borrower data and a fresh check of the audit chain, for a period of up to a year.
 */
export async function inspectionPack(ctx: RequestContext, input: { from: string; to: string }) {
  const from = new Date(`${input.from}T00:00:00Z`);
  const to = new Date(`${input.to}T23:59:59Z`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) throw new DomainError("BAD_DATE", "Give a start and end date, start first");
  await requireStepUp(ctx, "audit.read");
  if (to.getTime() - from.getTime() > 366 * 86_400_000) throw new DomainError("BAD_DATE", "An inspection pack covers at most a year");
  return act(ctx, "audit.read", {}, async (tx) => {
    const generatedAt = new Date();
    const decisions = await tx.select().from(memoDecisions).where(and(gte(memoDecisions.decidedAt, from), lte(memoDecisions.decidedAt, to))).orderBy(memoDecisions.decidedAt);
    const complaints = await tx.select().from(grievances).where(and(gte(grievances.createdAt, from), lte(grievances.createdAt, to))).orderBy(grievances.createdAt);
    const ex = await tx.select().from(exceptions).where(and(gte(exceptions.raisedAt, from), lte(exceptions.raisedAt, to))).orderBy(exceptions.raisedAt);
    const [access] = await tx.select({ n: sql<number>`count(*)::int` }).from(dataAccessEvents).where(and(gte(dataAccessEvents.occurredAt, from), lte(dataAccessEvents.occurredAt, to)));
    const breaks = await verifyAuditChain(tx);
    const pack = {
      generatedAt: generatedAt.toISOString(),
      period: { from: input.from, to: input.to },
      note: "Read-only extract from a proof of concept holding synthetic data only.",
      auditChain: { intact: breaks.length === 0, breaks: breaks.slice(0, 20) },
      creditDecisions: decisions.map((d) => ({ dealId: d.dealId, decision: d.decision, via: d.via, deciderId: d.deciderId, decidedAt: d.decidedAt, note: d.note, acknowledgedDeviations: d.acknowledgedDeviations })),
      complaints: complaints.map((g) => ({ ref: g.ref, category: g.category, status: g.status, raisedAt: g.createdAt, dueAt: g.dueAt, resolvedAt: g.resolvedAt, escalationLevel: g.escalationLevel })),
      exceptions: ex.map((e) => ({ code: e.code, severity: e.severity, title: e.title, status: e.status, raisedAt: e.raisedAt, controlCode: e.controlCode })),
      staffAccessToBorrowerData: access?.n ?? 0,
    };
    await writeAudit(tx, actorOf(ctx), { action: "inspection_pack.generated", entityType: "report", entityId: null, after: { from: input.from, to: input.to, decisions: decisions.length, complaints: complaints.length, exceptions: ex.length, chainIntact: breaks.length === 0 } });
    return pack;
  });
}

/**
 * Non-circumvention evidence (LEG-5): for one borrower, each lender's NDA, room openings and
 * downloads, first and last access, and when the protection period in the lender agreement ends.
 */
export async function nonCircumventionReport(ctx: RequestContext, borrowerOrgId: string) {
  return act(ctx, "lender.view", {}, async (tx) => {
    const terms = ((await getEffectiveConfigTx(tx, "lenders.agreement_terms"))?.value ?? initial("lenders.agreement_terms")) as { non_circumvention_months: number };
    const rows = (await tx.execute(sql`select d.code as deal_code, o.name as lender, dl.status, dl.teaser_sent_at, dl.nda_signed_at, dl.nda_signed_name, dl.nda_sha256,
        count(v.id) filter (where v.action = 'open_room')::int as opens,
        count(v.id) filter (where v.action = 'download')::int as downloads,
        min(v.at) as first_access, max(v.at) as last_access
      from deal_lenders dl join deals d on d.id = dl.deal_id join organizations o on o.id = dl.lender_org_id
      left join deal_views v on v.deal_id = dl.deal_id and v.lender_org_id = dl.lender_org_id
      where d.borrower_org_id = ${borrowerOrgId} and (dl.teaser_sent_at is not null or dl.nda_signed_at is not null)
      group by d.code, o.name, dl.status, dl.teaser_sent_at, dl.nda_signed_at, dl.nda_signed_name, dl.nda_sha256 order by d.code, o.name`)).rows as {
      deal_code: string; lender: string; status: string; teaser_sent_at: string | null; nda_signed_at: string | null; nda_signed_name: string | null; nda_sha256: string | null; opens: number; downloads: number; first_access: string | null; last_access: string | null;
    }[];
    const entries = rows.map((r) => {
      const anchor = r.last_access ?? r.nda_signed_at ?? r.teaser_sent_at;
      const until = anchor ? new Date(anchor) : null;
      if (until) until.setUTCMonth(until.getUTCMonth() + terms.non_circumvention_months);
      return { dealCode: r.deal_code, lender: r.lender, status: r.status, teaserSentAt: r.teaser_sent_at, ndaSignedAt: r.nda_signed_at, ndaSignedName: r.nda_signed_name, ndaSha256: r.nda_sha256, roomOpens: r.opens, downloads: r.downloads, firstAccess: r.first_access, lastAccess: r.last_access, protectedUntil: until?.toISOString() ?? null };
    });
    await writeAudit(tx, actorOf(ctx), { action: "report.non_circumvention", entityType: "borrower", entityId: borrowerOrgId, after: { lenders: entries.length } });
    return { borrowerOrgId, months: terms.non_circumvention_months, generatedAt: new Date().toISOString(), entries };
  });
}

/** Lost leads by reason category (SALES-5). */
export async function lostReasonsTx(tx: Tx) {
  return (await tx.execute(sql`select coalesce(rejected_category, 'other') as category, count(*)::int as leads from leads where status = 'rejected' group by 1 order by 2 desc`)).rows as { category: string; leads: number }[];
}
