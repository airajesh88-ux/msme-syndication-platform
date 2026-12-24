import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  MockAccountAggregatorAdapter,
  MockGstMonthlyAdapter,
  MockLitigationAdapter,
  MockMcaAdapter,
  parseStatementCsv,
  VendorError,
  type AccountAggregatorAdapter,
  type GstMonthlyAdapter,
  type LitigationAdapter,
  type McaAdapter,
  type StatementMonth,
} from "@msme/adapters";
import { writeAudit } from "@msme/audit";
import { adapterHealth, borrowerProfiles, consentEvents, crossChecks, dataPoints, dataPulls, deals, documents, documentVersions, integrationCalls, slaTimers, tasks, workflowInstances, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, logDenial, logStaffAccess, read, type RequestContext } from "../context";
import { raiseException } from "../controls/exceptions";
import { getStorage } from "../documents/storage";
import { activeConsentTx, CONSENT_PURPOSES, type ConsentPurpose } from "../onboarding/consents";
import { platformOrgId } from "../workflow/config";

let gst: GstMonthlyAdapter = new MockGstMonthlyAdapter();
export { MockGstMonthlyAdapter as MockGstMonthlyAdapterForTests };
let mca: McaAdapter = new MockMcaAdapter();
let litigation: LitigationAdapter = new MockLitigationAdapter();
let aa: AccountAggregatorAdapter = new MockAccountAggregatorAdapter();
/** Swap sources (tests, or live vendors behind flags in M15). */
export function setDataSources(s: { gst?: GstMonthlyAdapter; mca?: McaAdapter; litigation?: LitigationAdapter; aa?: AccountAggregatorAdapter }) {
  if (s.gst) gst = s.gst;
  if (s.mca) mca = s.mca;
  if (s.litigation) litigation = s.litigation;
  if (s.aa) aa = s.aa;
}

export const PULL_KINDS = {
  gst_monthly: { label: "GST turnover by month", purpose: "gst_pull", source: "gst", fallback: "Get 12 months of GST turnover from the GSTR-3B returns and key it in" },
  mca: { label: "Company filings (MCA)", purpose: "kyc_verification", source: "mca", fallback: "Get the company's MCA master data and last three years' filed revenue and key them in" },
  litigation: { label: "Litigation search", purpose: "kyc_verification", source: "litigation", fallback: "Run the litigation search by hand and record the cases found" },
  aa_statements: { label: "Bank statements (Account Aggregator)", purpose: "bank_statement_analysis", source: "account_aggregator", fallback: "Get bank statements from the borrower and key in the monthly credits" },
} as const satisfies Record<string, { label: string; purpose: ConsentPurpose; source: string; fallback: string }>;
export type PullKind = keyof typeof PULL_KINDS;

export const FIELD_LABELS: Record<string, string> = {
  "gst.monthly_turnover": "GST turnover by month",
  "gst.filings_on_time": "GST returns filed on time (of 12)",
  "mca.master": "Company master data (MCA)",
  "mca.filings": "Filed financials (MCA)",
  "litigation.cases": "Court cases",
  "bank.monthly": "Bank credits and debits by month",
  "audited.revenue": "Audited revenue, latest year",
  "audited.profit": "Audited profit after tax, latest year",
};
export const MANUAL_FIELDS = ["audited.revenue", "audited.profit", "gst.monthly_turnover", "bank.monthly", "mca.filings", "litigation.cases"] as const;

type RetryConfig = { attempts: number; backoff_ms: number; breaker_threshold: number; breaker_minutes: number };
type Tolerances = { gst_vs_bank_pct: number; aa_vs_upload_pct: number; audited_vs_mca_pct: number };
async function cfg<T>(tx: Tx, key: string): Promise<T> {
  const v = await getEffectiveConfigTx(tx, key);
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === key)!.initial) as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Circuit breaker: closed lets calls through; open refuses them until the cool-off ends. */
async function breakerAllows(tx: Tx, adapter: string) {
  const [h] = await tx.select().from(adapterHealth).where(eq(adapterHealth.adapter, adapter));
  if (!h || h.state === "closed") return true;
  return Boolean(h.openedUntil && h.openedUntil.getTime() <= Date.now()); // half-open: one trial call
}
async function recordOutcome(tx: Tx, adapter: string, ok: boolean, error: string | null, rc: RetryConfig) {
  const [h] = await tx.select().from(adapterHealth).where(eq(adapterHealth.adapter, adapter)).for("update");
  const now = new Date();
  if (ok) {
    await tx.insert(adapterHealth).values({ adapter, state: "closed", consecutiveFailures: 0, lastSuccessAt: now, updatedAt: now }).onConflictDoUpdate({ target: adapterHealth.adapter, set: { state: "closed", consecutiveFailures: 0, openedUntil: null, lastSuccessAt: now, updatedAt: now } });
    return { opened: false };
  }
  const failures = (h?.consecutiveFailures ?? 0) + 1;
  const open = failures >= rc.breaker_threshold;
  const openedUntil = open ? new Date(now.getTime() + rc.breaker_minutes * 60_000) : null;
  await tx
    .insert(adapterHealth)
    .values({ adapter, state: open ? "open" : "closed", consecutiveFailures: failures, openedUntil, lastError: error, lastFailureAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: adapterHealth.adapter, set: { state: open ? "open" : "closed", consecutiveFailures: failures, openedUntil, lastError: error, lastFailureAt: now, updatedAt: now } });
  return { opened: open && h?.state !== "open" };
}

async function dealContext(tx: Tx, dealId: string) {
  const [row] = await tx
    .select({ deal: deals, state: workflowInstances.state })
    .from(deals)
    .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
    .where(eq(deals.id, dealId));
  if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
  const [profile] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, row.deal.borrowerOrgId));
  return { ...row, profile: profile ?? null };
}

/** A task for a person to get the data by hand when a source is down or refuses. */
async function fallbackTask(tx: Tx, ctx: RequestContext, d: Awaited<ReturnType<typeof dealContext>>, kind: PullKind, reason: string) {
  const key = `data_fallback_${kind}`;
  const [open] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.dealId, d.deal.id), eq(tasks.templateKey, key), eq(tasks.status, "open")));
  if (open) return open.id;
  const dueAt = new Date(Date.now() + 48 * 3_600_000);
  const orgId = await platformOrgId(tx);
  const [t] = await tx
    .insert(tasks)
    .values({ orgId, dealId: d.deal.id, dealRef: d.deal.code, workflowState: d.state, title: `${PULL_KINDS[kind].fallback} (${reason})`, assigneeRole: "credit_analyst", required: false, dueAt, templateKey: key, href: `/staff/deals/${d.deal.id}/data`, createdBy: ctx.principal.userId })
    .returning();
  await tx.insert(slaTimers).values({ taskId: t!.id, orgId, dueAt });
  await writeAudit(tx, actorOf(ctx), { action: "data.fallback_task_created", entityType: "task", entityId: t!.id, after: { dealRef: d.deal.code, kind, reason } });
  return t!.id;
}

async function supersede(tx: Tx, dealId: string, field: string, source: string) {
  await tx.update(dataPoints).set({ supersededAt: new Date() }).where(and(eq(dataPoints.dealId, dealId), eq(dataPoints.field, field), eq(dataPoints.source, source), isNull(dataPoints.supersededAt)));
}
async function addPoint(tx: Tx, p: typeof dataPoints.$inferInsert) {
  await supersede(tx, p.dealId!, p.field, p.source);
  const [row] = await tx.insert(dataPoints).values(p).returning();
  return row!;
}

async function call(kind: PullKind, d: Awaited<ReturnType<typeof dealContext>>) {
  const seed = d.profile?.gstin ?? d.deal.borrowerOrgId;
  const name = d.profile?.legalName ?? d.deal.name;
  switch (kind) {
    case "gst_monthly":
      if (!d.profile?.gstin) throw new DomainError("INCOMPLETE", "The borrower has not entered a GSTIN yet");
      return { adapter: gst.name, out: await gst.monthly(d.profile.gstin) };
    case "mca":
      return { adapter: mca.name, out: await mca.company({ cin: d.profile?.cin, legalName: name, salesSeed: seed }) };
    case "litigation":
      return { adapter: litigation.name, out: { cases: await litigation.cases({ legalName: name }) } };
    case "aa_statements":
      return { adapter: aa.name, out: await aa.statements({ salesSeed: seed }) };
  }
}
const adapterName = (kind: PullKind) => ({ gst_monthly: gst.name, mca: mca.name, litigation: litigation.name, aa_statements: aa.name })[kind];

function pointsFor(kind: PullKind, out: unknown): { field: string; value: unknown; asOf?: string }[] {
  const o = out as Record<string, unknown>;
  switch (kind) {
    case "gst_monthly": {
      const months = o.months as { month: string }[];
      return [{ field: "gst.monthly_turnover", value: months, asOf: months.at(-1)?.month }, { field: "gst.filings_on_time", value: o.filingsOnTime }];
    }
    case "mca": {
      const { filings, ...master } = o;
      return [{ field: "mca.master", value: master }, { field: "mca.filings", value: filings, asOf: (filings as { fiscalYear: string }[])[0]?.fiscalYear }];
    }
    case "litigation":
      return [{ field: "litigation.cases", value: o.cases }];
    case "aa_statements": {
      const months = o.months as { month: string }[];
      return [{ field: "bank.monthly", value: months, asOf: months.at(-1)?.month }];
    }
  }
}

/**
 * Runs one outside pull for a deal's borrower: consent check, circuit breaker, retries with
 * backoff, provenance on every figure, and a fallback task for a person if the source fails.
 */
export async function runPull(ctx: RequestContext, dealId: string, kind: PullKind) {
  const spec = PULL_KINDS[kind];
  return act(ctx, "data.pull", {}, async (tx) => {
    const d = await dealContext(tx, dealId);
    const consent = await activeConsentTx(tx, d.deal.borrowerOrgId, spec.purpose);
    if (!consent) {
      await logDenial(ctx, "data.pull", "NO_CONSENT", `${kind} for ${d.deal.code}`, "CON-01");
      throw new DomainError("NO_CONSENT", `There is no current consent for ${CONSENT_PURPOSES[spec.purpose].label.toLowerCase()}`);
    }
    const rc = await cfg<RetryConfig>(tx, "data.retry");
    const name = adapterName(kind);
    if (!(await breakerAllows(tx, name))) {
      const taskId = await fallbackTask(tx, ctx, d, kind, "source paused after repeated failures");
      return { status: "skipped" as const, reason: "The source is paused after repeated failures; a task was created to get the data by hand", taskId };
    }
    let attempts = 0;
    let lastError = "";
    let result: Awaited<ReturnType<typeof call>> | null = null;
    while (attempts < rc.attempts) {
      attempts++;
      const t0 = performance.now();
      try {
        result = await call(kind, d);
        await tx.insert(integrationCalls).values({ adapter: name, operation: kind, status: "succeeded", latencyMs: Math.round(performance.now() - t0), consentId: consent.id, requestId: ctx.meta.requestId ?? null });
        break;
      } catch (e) {
        if (e instanceof DomainError) throw e;
        lastError = e instanceof Error ? e.message : String(e);
        await tx.insert(integrationCalls).values({ adapter: name, operation: kind, status: "failed", latencyMs: Math.round(performance.now() - t0), consentId: consent.id, requestId: ctx.meta.requestId ?? null });
        const retryable = !(e instanceof VendorError) || e.retryable;
        if (!retryable) break;
        if (attempts < rc.attempts) await sleep(rc.backoff_ms * 2 ** (attempts - 1));
      }
    }
    const [pull] = await tx
      .insert(dataPulls)
      .values({ orgId: d.deal.borrowerOrgId, dealId, kind, purpose: spec.purpose, consentId: consent.id, adapter: name, status: result ? "succeeded" : "failed", result: (result?.out ?? null) as object | null, attempts, error: result ? null : lastError, requestedBy: ctx.principal.userId })
      .returning();
    await tx.insert(consentEvents).values({ consentId: consent.id, orgId: d.deal.borrowerOrgId, event: "used", actorUserId: ctx.principal.userId, dataPullId: pull!.id });
    const { opened } = await recordOutcome(tx, name, Boolean(result), result ? null : lastError, rc);
    await writeAudit(tx, actorOf(ctx), { action: "data.pulled", entityType: "data_pull", entityId: pull!.id, after: { kind, dealRef: d.deal.code, status: pull!.status, attempts } });
    if (!result) {
      const taskId = await fallbackTask(tx, ctx, d, kind, `source failed after ${attempts} tries`);
      if (opened) {
        await raiseException(tx, actorOf(ctx), {
          code: "DATA_SOURCE_DOWN",
          severity: "medium",
          title: `${spec.label}: source paused after repeated failures`,
          entityType: "adapter",
          entityId: name,
          detail: { lastError, minutes: rc.breaker_minutes },
          controlCode: "DATA-02",
          dedupeKey: `adapter-down:${name}`,
        });
      }
      return { status: "failed" as const, reason: lastError, taskId, attempts };
    }
    for (const p of pointsFor(kind, result.out)) {
      await addPoint(tx, { orgId: d.deal.borrowerOrgId, dealId, field: p.field, value: p.value as object, source: spec.source, adapter: name, dataPullId: pull!.id, asOf: p.asOf ?? null });
    }
    await tx.update(tasks).set({ status: "done", completedAt: new Date(), completedBy: ctx.principal.userId, completionNote: "Data arrived from the source" }).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, `data_fallback_${kind}`), eq(tasks.status, "open")));
    return { status: "succeeded" as const, attempts, pullId: pull!.id };
  });
}

export async function runAllPulls(ctx: RequestContext, dealId: string) {
  const out: Record<string, unknown> = {};
  for (const kind of Object.keys(PULL_KINDS) as PullKind[]) {
    try {
      out[kind] = await runPull(ctx, dealId, kind);
    } catch (e) {
      out[kind] = { status: "refused", reason: e instanceof Error ? e.message : String(e) };
    }
  }
  return out;
}

/** Reads clean CSV bank statements uploaded for the deal into monthly figures, linked to the file version. */
export async function readBankStatements(ctx: RequestContext, dealId: string) {
  return act(ctx, "data.pull", {}, async (tx) => {
    const d = await dealContext(tx, dealId);
    const versions = await tx
      .select({ v: documentVersions })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(and(eq(documents.dealId, dealId), eq(documents.requirementKey, "bank_statements"), eq(documentVersions.scanStatus, "clean")))
      .orderBy(desc(documentVersions.uploadedAt));
    const latest = versions[0]?.v;
    if (!latest) throw new DomainError("NO_FILE", "No scanned bank statement has been uploaded for this deal");
    const isCsv = /csv/.test(latest.contentType) || /\.csv$/i.test(latest.filename);
    if (!isCsv) {
      const [t] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "data_fallback_statement_read"), eq(tasks.status, "open")));
      if (!t) {
        const orgId = await platformOrgId(tx);
        const dueAt = new Date(Date.now() + 48 * 3_600_000);
        const [nt] = await tx.insert(tasks).values({ orgId, dealId, dealRef: d.deal.code, workflowState: d.state, title: "Key in monthly credits and debits from the uploaded bank statement (not a CSV file)", assigneeRole: "credit_analyst", required: false, dueAt, templateKey: "data_fallback_statement_read", href: `/staff/deals/${dealId}/data`, createdBy: ctx.principal.userId }).returning();
        await tx.insert(slaTimers).values({ taskId: nt!.id, orgId, dueAt });
      }
      return { status: "manual" as const, reason: "The statement is not a CSV file, so a person needs to key in the totals; a task was created" };
    }
    const bytes = await getStorage().get(latest.storageKey);
    const parsed = parseStatementCsv(Buffer.from(bytes).toString("utf8"));
    if (parsed.months.length === 0) throw new DomainError("UNREADABLE", parsed.problems[0] ?? "No transactions found in the file");
    const point = await addPoint(tx, { orgId: d.deal.borrowerOrgId, dealId, field: "bank.monthly", value: parsed.months as unknown as object, source: "bank_statement_upload", documentVersionId: latest.id, asOf: parsed.months.at(-1)?.month ?? null, note: parsed.problems.length ? `${parsed.problems.length} rows skipped` : null });
    await writeAudit(tx, actorOf(ctx), { action: "data.statement_read", entityType: "data_point", entityId: point.id, after: { dealRef: d.deal.code, months: parsed.months.length, rows: parsed.rows, skipped: parsed.problems.length } });
    await tx.update(tasks).set({ status: "done", completedAt: new Date(), completedBy: ctx.principal.userId, completionNote: "Statement read" }).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "data_fallback_statement_read"), eq(tasks.status, "open")));
    return { status: "read" as const, months: parsed.months.length, skipped: parsed.problems };
  });
}

const monthsSchema = z.array(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), rupees: z.coerce.number().nonnegative() }));
const manualSchema = z.object({
  dealId: z.string().uuid(),
  field: z.enum(MANUAL_FIELDS),
  amountRupees: z.coerce.number().nonnegative().optional(),
  months: z.string().optional(), // "2026-01: 50000000, 2026-02: 52000000"
  text: z.string().max(2000).optional(),
  asOf: z.string().max(20).optional(),
  note: z.string().trim().min(5, "Say where the figure came from").max(500),
});

/** A person keys in a figure (fallback, or audited accounts read from the PDF). The person is the source. */
export async function enterFigure(ctx: RequestContext, raw: z.input<typeof manualSchema>) {
  const input = manualSchema.parse(raw);
  return act(ctx, "data.pull", {}, async (tx) => {
    const d = await dealContext(tx, input.dealId);
    let value: unknown;
    if (input.field === "audited.revenue" || input.field === "audited.profit") {
      if (input.amountRupees === undefined) throw new DomainError("INVALID", "Enter the amount in rupees");
      value = { paise: String(BigInt(Math.round(input.amountRupees * 100))) };
    } else if (input.field === "gst.monthly_turnover" || input.field === "bank.monthly") {
      const parsed = monthsSchema.parse((input.months ?? "").split(",").filter((s) => s.trim()).map((s) => { const [month, rupees] = s.split(":").map((x) => x.trim()); return { month, rupees }; }));
      if (parsed.length === 0) throw new DomainError("INVALID", "Enter months as 2026-01: 50000000, 2026-02: 52000000");
      value = input.field === "gst.monthly_turnover"
        ? parsed.map((m) => ({ month: m.month, paise: String(BigInt(Math.round(m.rupees * 100))) }))
        : parsed.map((m) => ({ month: m.month, creditsPaise: String(BigInt(Math.round(m.rupees * 100))), debitsPaise: "0", closingPaise: "0", bounces: 0 }));
    } else if (input.field === "mca.filings") {
      if (input.amountRupees === undefined) throw new DomainError("INVALID", "Enter the latest filed revenue in rupees");
      value = [{ fiscalYear: input.asOf || "latest", revenuePaise: String(BigInt(Math.round(input.amountRupees * 100))), profitPaise: "0", netWorthPaise: "0" }];
    } else {
      value = { summary: input.text ?? "" };
    }
    const point = await addPoint(tx, { orgId: d.deal.borrowerOrgId, dealId: input.dealId, field: input.field, value: value as object, source: "manual", enteredBy: ctx.principal.userId, note: input.note, asOf: input.asOf || null });
    await writeAudit(tx, actorOf(ctx), { action: "data.entered", entityType: "data_point", entityId: point.id, after: { dealRef: d.deal.code, field: input.field, note: input.note } });
    const kindFor: Record<string, string[]> = { "gst.monthly_turnover": ["data_fallback_gst_monthly"], "bank.monthly": ["data_fallback_aa_statements", "data_fallback_statement_read"], "mca.filings": ["data_fallback_mca"], "litigation.cases": ["data_fallback_litigation"] };
    const keys = kindFor[input.field] ?? [];
    if (keys.length) await tx.update(tasks).set({ status: "done", completedAt: new Date(), completedBy: ctx.principal.userId, completionNote: "Figure keyed in" }).where(and(eq(tasks.dealId, input.dealId), inArray(tasks.templateKey, keys), eq(tasks.status, "open")));
    return point;
  });
}

const sumPaise = (xs: { paise?: string; creditsPaise?: string }[]) => xs.reduce((a, m) => a + BigInt(m.paise ?? m.creditsPaise ?? "0"), 0n);
const pctDiff = (a: bigint, b: bigint) => (b === 0n ? Infinity : (Math.abs(Number(a - b)) / Number(b)) * 100);

/**
 * Cross-checks (M7): GST sales against bank credits, Account Aggregator against uploaded
 * statements, and audited revenue against what was filed with MCA. A mismatch beyond the
 * configured tolerance raises an exception for the deal.
 */
export async function runCrossChecks(ctx: RequestContext, dealId: string) {
  return act(ctx, "data.pull", {}, async (tx) => {
    const d = await dealContext(tx, dealId);
    const tol = await cfg<Tolerances>(tx, "data.cross_check_tolerances");
    const current = await tx.select().from(dataPoints).where(and(eq(dataPoints.dealId, dealId), isNull(dataPoints.supersededAt)));
    const pick = (field: string, sources?: string[]) => current.filter((p) => p.field === field && (!sources || sources.includes(p.source))).sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime())[0];
    const results: { checkKey: string; status: "pass" | "mismatch" | "not_enough_data"; detail: Record<string, unknown> }[] = [];

    // 1. GST turnover against bank credits over the same months (credits include GST collected).
    const g = pick("gst.monthly_turnover");
    const bank = pick("bank.monthly", ["account_aggregator", "bank_statement_upload", "manual"]);
    if (!g || !bank) results.push({ checkKey: "gst_vs_bank", status: "not_enough_data", detail: { needs: [!g && "GST turnover", !bank && "bank statements"].filter(Boolean) } });
    else {
      const gm = g.value as { month: string; paise: string }[];
      const bm = bank.value as StatementMonth[];
      const months = gm.map((m) => m.month).filter((m) => bm.some((b) => b.month === m));
      const gTotal = sumPaise(gm.filter((m) => months.includes(m.month)));
      const bTotal = sumPaise(bm.filter((m) => months.includes(m.month)));
      const ratio = gTotal === 0n ? 0 : Number(bTotal) / Number(gTotal);
      const low = 1 - tol.gst_vs_bank_pct / 100;
      const high = 1.18 + tol.gst_vs_bank_pct / 100;
      results.push({ checkKey: "gst_vs_bank", status: months.length < 3 ? "not_enough_data" : ratio >= low && ratio <= high ? "pass" : "mismatch", detail: { months: months.length, gstPaise: String(gTotal), bankCreditsPaise: String(bTotal), ratio: Number(ratio.toFixed(3)), allowed: [Number(low.toFixed(2)), Number(high.toFixed(2))], gstPoint: g.id, bankPoint: bank.id, bankSource: bank.source } });
    }

    // 2. Account Aggregator against the uploaded statement, month by month.
    const viaAa = pick("bank.monthly", ["account_aggregator"]);
    const upload = pick("bank.monthly", ["bank_statement_upload"]);
    if (!viaAa || !upload) results.push({ checkKey: "aa_vs_upload", status: "not_enough_data", detail: { needs: [!viaAa && "Account Aggregator data", !upload && "an uploaded CSV statement"].filter(Boolean) } });
    else {
      const a = viaAa.value as StatementMonth[];
      const u = upload.value as StatementMonth[];
      const off = a
        .map((m) => ({ month: m.month, aa: BigInt(m.creditsPaise), up: u.find((x) => x.month === m.month) }))
        .filter((m) => m.up)
        .map((m) => ({ month: m.month, pct: Number(pctDiff(BigInt(m.up!.creditsPaise), m.aa).toFixed(2)) }))
        .filter((m) => m.pct > tol.aa_vs_upload_pct);
      results.push({ checkKey: "aa_vs_upload", status: off.length ? "mismatch" : "pass", detail: { monthsOff: off, tolerancePct: tol.aa_vs_upload_pct, aaPoint: viaAa.id, uploadPoint: upload.id } });
    }

    // 3. Audited revenue against the revenue filed with MCA for the latest year.
    const audited = pick("audited.revenue");
    const filed = pick("mca.filings");
    if (!audited || !filed) results.push({ checkKey: "audited_vs_mca", status: "not_enough_data", detail: { needs: [!audited && "audited revenue", !filed && "MCA filings"].filter(Boolean) } });
    else {
      const a = BigInt((audited.value as { paise: string }).paise);
      const f = BigInt((filed.value as { revenuePaise: string }[])[0]!.revenuePaise);
      const pct = pctDiff(a, f);
      results.push({ checkKey: "audited_vs_mca", status: pct <= tol.audited_vs_mca_pct ? "pass" : "mismatch", detail: { auditedPaise: String(a), filedPaise: String(f), differencePct: Number(pct.toFixed(2)), tolerancePct: tol.audited_vs_mca_pct, auditedPoint: audited.id, filedPoint: filed.id } });
    }

    const saved = [];
    for (const r of results) {
      let exceptionId: string | null = null;
      if (r.status === "mismatch") {
        const ex = await raiseException(tx, actorOf(ctx), {
          code: "DATA_MISMATCH",
          severity: "high",
          title: `${d.deal.code}: ${CHECK_LABELS[r.checkKey]} do not agree`,
          entityType: "deal",
          entityId: dealId,
          detail: r.detail,
          controlCode: "DATA-01",
          ownerRole: "credit_head",
          dedupeKey: `cross-check:${dealId}:${r.checkKey}`,
        });
        exceptionId = ex.exception.id;
      }
      const [row] = await tx.insert(crossChecks).values({ orgId: d.deal.borrowerOrgId, dealId, checkKey: r.checkKey, status: r.status, detail: r.detail, exceptionId, ranBy: ctx.principal.userId }).returning();
      saved.push(row!);
    }
    await writeAudit(tx, actorOf(ctx), { action: "data.cross_checked", entityType: "deal", entityId: dealId, after: Object.fromEntries(results.map((r) => [r.checkKey, r.status])) });
    return saved;
  });
}

export const CHECK_LABELS: Record<string, string> = {
  gst_vs_bank: "GST sales and bank credits",
  aa_vs_upload: "Account Aggregator data and the uploaded statement",
  audited_vs_mca: "Audited revenue and MCA filings",
};

/** Everything the data page shows: current figures with their source, history, latest cross-checks, source health. */
export async function dealData(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    await logStaffAccess(tx, ctx, { dealId }, "deal.data");
    const d = await dealContext(tx, dealId);
    const points = await tx.select().from(dataPoints).where(eq(dataPoints.dealId, dealId)).orderBy(desc(dataPoints.fetchedAt));
    const pulls = await tx.select().from(dataPulls).where(eq(dataPulls.dealId, dealId)).orderBy(desc(dataPulls.occurredAt)).limit(30);
    const checks = await tx.execute(sql`select distinct on (check_key) * from cross_checks where deal_id = ${dealId} order by check_key, ran_at desc`);
    const health = await tx.select().from(adapterHealth);
    const fallbacks = await tx.select().from(tasks).where(and(eq(tasks.dealId, dealId), sql`${tasks.templateKey} like 'data_fallback_%'`)).orderBy(desc(tasks.createdAt));
    return { deal: d.deal, state: d.state, profile: d.profile, points, pulls, checks: checks.rows as unknown as (typeof crossChecks.$inferSelect & { check_key: string; ran_at: Date })[], health, fallbacks };
  });
}
