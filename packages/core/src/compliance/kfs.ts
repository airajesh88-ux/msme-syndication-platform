import { and, desc, eq } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { deals, keyFactStatements, mandateLetters, termSheets, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { sha256 } from "../crm/documents";
import { grievanceOfficerTx } from "./service";

/**
 * Key fact statement (role review LEG-3). Off unless compliance.lsp_mode is on, which waits for
 * counsel's opinion on whether the platform is a lending service provider. Money stays in integer
 * paise; rates are in basis points. Repayment is assumed monthly and amortising (equal instalments)
 * unless a lender's sanction letter says otherwise, and the statement says so.
 */
export type LspMode = { enabled: boolean; cooling_off_days: number; penal_charges: string; recovery: string };
type FeeSchedule = { arrangement_fee_bps: number; gst_rate_bps: number; minimum_fee_paise: string };
export type KfsAllocation = { lender: string; amountPaise: string; rateBps: number; tenorMonths: number };

export interface KfsLine {
  lender: string;
  principalPaise: string;
  rateBps: number;
  tenorMonths: number;
  instalments: number;
  instalmentPaise: string;
  totalInterestPaise: string;
  feesPaise: string;
  netDisbursedPaise: string;
  totalRepayablePaise: string;
  aprBps: number;
}
export interface KfsFigures {
  lines: KfsLine[];
  facility: { principalPaise: string; arrangementFeePaise: string; gstPaise: string; feesPaise: string; netDisbursedPaise: string; totalInterestPaise: string; totalRepayablePaise: string; aprBps: number };
}

/** Equal monthly instalment in paise (rounded to the nearest paisa). */
export function monthlyInstalment(principalPaise: bigint, rateBps: number, months: number): bigint {
  if (months <= 0) throw new Error("Tenor must be at least one month");
  const r = rateBps / 10_000 / 12;
  const p = Number(principalPaise);
  if (r === 0) return BigInt(Math.round(p / months));
  const f = Math.pow(1 + r, months);
  return BigInt(Math.round((p * r * f) / (f - 1)));
}

/**
 * Annual percentage rate: the monthly internal rate of return of the borrower's cash flows
 * (amount actually received at the start, instalments after) times 12, in basis points.
 */
export function aprBps(netReceivedPaise: bigint, instalments: bigint[]): number {
  const net = Number(netReceivedPaise);
  const flows = instalments.map(Number);
  const pv = (m: number) => flows.reduce((s, c, i) => s + c / Math.pow(1 + m, i + 1), 0);
  if (net <= 0 || pv(0) <= net) return 0;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > net) lo = mid;
    else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * 12 * 10_000);
}

/** The figures for a fully allocated term sheet. Fees are the arranger's fee plus GST, shared across lenders by amount. */
export function computeKfs(allocations: KfsAllocation[], fee: { feeBps: number; gstRateBps: number; minimumFeePaise: bigint }): KfsFigures {
  if (!allocations.length) throw new Error("A key fact statement needs at least one lender's terms");
  const principal = allocations.reduce((s, a) => s + BigInt(a.amountPaise), 0n);
  const pct = (amount: bigint, bps: number) => (amount * BigInt(bps) + 5_000n) / 10_000n;
  // Same rounding as the mandate letter (rounded down to the paisa), which the invoice charges, so the
  // fee the borrower is shown here matches the fee on the letter and the invoice exactly.
  let arrangement = (principal * BigInt(fee.feeBps)) / 10_000n;
  if (arrangement < fee.minimumFeePaise) arrangement = fee.minimumFeePaise;
  const gst = pct(arrangement, fee.gstRateBps);
  const fees = arrangement + gst;

  let feesLeft = fees;
  const maxMonths = Math.max(...allocations.map((a) => a.tenorMonths));
  const facilityFlows = Array.from({ length: maxMonths }, () => 0n);
  const lines = allocations.map((a, i) => {
    const p = BigInt(a.amountPaise);
    // Last lender takes the rounding remainder so the shares add up to the fee exactly.
    const share = i === allocations.length - 1 ? feesLeft : (fees * p) / principal;
    feesLeft -= share;
    const emi = monthlyInstalment(p, a.rateBps, a.tenorMonths);
    const flows = Array.from({ length: a.tenorMonths }, () => emi);
    flows.forEach((c, m) => (facilityFlows[m] = facilityFlows[m]! + c));
    const repay = emi * BigInt(a.tenorMonths);
    return {
      lender: a.lender,
      principalPaise: String(p),
      rateBps: a.rateBps,
      tenorMonths: a.tenorMonths,
      instalments: a.tenorMonths,
      instalmentPaise: String(emi),
      totalInterestPaise: String(repay - p),
      feesPaise: String(share),
      netDisbursedPaise: String(p - share),
      totalRepayablePaise: String(repay),
      aprBps: aprBps(p - share, flows),
    };
  });
  const totalRepay = facilityFlows.reduce((s, c) => s + c, 0n);
  return {
    lines,
    facility: {
      principalPaise: String(principal),
      arrangementFeePaise: String(arrangement),
      gstPaise: String(gst),
      feesPaise: String(fees),
      netDisbursedPaise: String(principal - fees),
      totalInterestPaise: String(totalRepay - principal),
      totalRepayablePaise: String(totalRepay),
      aprBps: aprBps(principal - fees, facilityFlows),
    },
  };
}

/** JSON with object keys sorted, so the fingerprint survives Postgres reordering jsonb keys. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

async function configValue<T>(tx: Tx, key: string): Promise<T> {
  const v = await getEffectiveConfigTx(tx, key);
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === key)!.initial) as T;
}
export const lspModeTx = (tx: Tx) => configValue<LspMode>(tx, "compliance.lsp_mode");

/** Builds and stores the statement for a newly issued term sheet; does nothing while LSP mode is off. */
export async function issueKfsTx(tx: Tx, termSheetId: string, mode?: LspMode) {
  const lsp = mode ?? (await lspModeTx(tx));
  if (!lsp.enabled) return null;
  const [ts] = await tx.select().from(termSheets).where(eq(termSheets.id, termSheetId));
  if (!ts) throw new DomainError("NOT_FOUND", "Term sheet not found");
  const [deal] = await tx.select({ code: deals.code, borrowerOrgId: deals.borrowerOrgId }).from(deals).where(eq(deals.id, ts.dealId));
  const [mandate] = await tx
    .select({ feeBps: mandateLetters.feeBps })
    .from(mandateLetters)
    .where(and(eq(mandateLetters.dealId, ts.dealId), eq(mandateLetters.status, "signed")))
    .orderBy(desc(mandateLetters.signedAt))
    .limit(1);
  const fees = await configValue<FeeSchedule>(tx, "fees.schedule");
  const officer = await grievanceOfficerTx(tx);
  const figures = computeKfs(ts.allocations as KfsAllocation[], {
    feeBps: mandate?.feeBps ?? fees.arrangement_fee_bps,
    gstRateBps: fees.gst_rate_bps,
    minimumFeePaise: BigInt(fees.minimum_fee_paise),
  });
  const body = {
    format: "key-fact-statement",
    version: 1,
    deal: deal!.code,
    termSheetVersion: ts.versionNo,
    termSheetSha256: ts.sha256,
    ...figures,
    assumptions: "Equal monthly instalments from one month after disbursement. Each lender's sanction letter governs if it differs.",
    coolingOffDays: lsp.cooling_off_days,
    coolingOff: `You can leave the loan within ${lsp.cooling_off_days} days of disbursement by repaying the principal and the interest for those days, with no penalty.`,
    penalCharges: lsp.penal_charges,
    recovery: lsp.recovery,
    grievanceOfficer: { name: officer.name, email: officer.email, escalation: officer.escalation },
    serviceProvider: "The arranger acts as lending service provider for the lenders named above; it does not lend.",
  };
  const [row] = await tx.insert(keyFactStatements).values({ dealId: ts.dealId, termSheetId: ts.id, body, sha256: sha256(canonicalJson(body)) }).returning();
  await writeAudit(tx, { userId: null, orgId: null }, { action: "kfs.issued", entityType: "deal", entityId: ts.dealId, after: { termSheetVersion: ts.versionNo, aprBps: figures.facility.aprBps, sha256: row!.sha256 } });
  return row!;
}

/** The statement for a term sheet, for the borrower (its own deals only, by row security) and platform staff. */
export async function keyFactStatement(ctx: RequestContext, termSheetId: string) {
  return read(ctx, "task.view", async (tx) => {
    const [row] = await tx.select().from(keyFactStatements).where(eq(keyFactStatements.termSheetId, termSheetId));
    return row ?? null;
  });
}

/** The borrower's admin confirms it has read the statement; the term sheet can then be accepted. */
export async function acknowledgeKfs(ctx: RequestContext, kfsId: string) {
  return act(ctx, "term_sheet.accept", {}, async (tx) => {
    const [k] = await tx.select().from(keyFactStatements).where(eq(keyFactStatements.id, kfsId)).for("update");
    if (!k) throw new DomainError("NOT_FOUND", "Key fact statement not found");
    if (sha256(canonicalJson(k.body)) !== k.sha256) throw new DomainError("TAMPERED", "The statement does not match its fingerprint");
    if (k.acknowledgedAt) return { ok: true, already: true };
    await tx.update(keyFactStatements).set({ acknowledgedBy: ctx.principal.userId, acknowledgedAt: new Date(), acknowledgedIp: ctx.meta.ip ?? null }).where(eq(keyFactStatements.id, k.id));
    await writeAudit(tx, actorOf(ctx), { action: "kfs.acknowledged", entityType: "deal", entityId: k.dealId, after: { kfsId: k.id, sha256: k.sha256 } });
    return { ok: true, already: false };
  });
}

/** Acceptance gate: with LSP mode on, the term sheet needs its statement, read and acknowledged. */
export async function kfsGateTx(tx: Tx, termSheetId: string) {
  const lsp = await lspModeTx(tx);
  const [k] = await tx.select({ acknowledgedAt: keyFactStatements.acknowledgedAt }).from(keyFactStatements).where(eq(keyFactStatements.termSheetId, termSheetId));
  if (!k) {
    if (lsp.enabled) throw new DomainError("KFS_MISSING", "This term sheet has no key fact statement; ask your relationship manager to issue a new version");
    return;
  }
  if (!k.acknowledgedAt) throw new DomainError("KFS_NOT_ACKNOWLEDGED", "Read and acknowledge the key fact statement before accepting the term sheet");
}
