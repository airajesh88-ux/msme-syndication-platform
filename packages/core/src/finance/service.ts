import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import {
  bankAccounts,
  closingConditions,
  commitments,
  deals,
  disbursements,
  invoices,
  leads,
  mandateLetters,
  organizations,
  payees,
  payoutBatches,
  payouts,
  receipts,
  reconBreaks,
  reconRuns,
  referralAgreements,
  referralPartners,
  SYSTEM_CONTEXT,
  withTenant,
  workflowInstances,
  type Tx,
} from "@msme/db";
import { getFieldCrypto } from "../adapters";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { csvCell } from "../csv";
import { istDate, istYear } from "../time";
import { notifyRole, raiseException, recordControlRun } from "../controls/exceptions";
import { notifyOrg } from "../crm/notify";
import { sha256 } from "../crm/documents";
import { getStorage } from "../documents/storage";
import { defineJob, runJob } from "../jobs/runner";

export type FinanceRules = { invoice_due_days: number; tds_bps: number; payout_dual_approval_above_paise: string; penny_name_match_pct: number };
const SYSTEM = { userId: null, orgId: null };

async function rules(tx: Tx) {
  const v = await getEffectiveConfigTx(tx, "finance.rules");
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "finance.rules")!.initial) as FinanceRules;
}
async function gstRateBps(tx: Tx) {
  const v = await getEffectiveConfigTx(tx, "fees.schedule");
  return ((v?.value ?? CONFIG_ITEMS.find((c) => c.key === "fees.schedule")!.initial) as { gst_rate_bps: number }).gst_rate_bps;
}
const rupeesToPaise = (r: string | number) => {
  const raw = String(r).replace(/[,\s₹]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw new DomainError("INVALID", `"${r}" is not an amount`);
  return BigInt(Math.round(Number(raw) * 100));
};
export const rupees = (p: bigint | string) => {
  const v = BigInt(p);
  return `${v / 100n}.${String(v % 100n).padStart(2, "0")}`;
};
/** Basis points of an amount, rounded half up to the paisa. */
export const bpsOf = (amount: bigint, bps: number) => (amount * BigInt(bps) + 5_000n) / 10_000n;
// Business dates are Indian dates: a lender confirming today's date at 01:00 IST must not be told it is in the future.
const today = () => istDate();
const addDays = (days: number) => istDate(new Date(), days);

async function dealState(tx: Tx, dealId: string) {
  const [row] = await tx.select({ deal: deals, state: workflowInstances.state }).from(deals).innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id))).where(eq(deals.id, dealId));
  if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
  return row;
}

// ---------------------------------------------------------------- closing tracker

const conditionSchema = z.object({ dealId: z.string().uuid(), title: z.string().trim().min(3).max(300), ownerParty: z.enum(["borrower", "arranger", "lender"]), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), lenderOrgId: z.string().uuid().optional() });

export async function addClosingCondition(ctx: RequestContext, raw: z.input<typeof conditionSchema>) {
  const input = conditionSchema.parse(raw);
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    const { state } = await dealState(tx, input.dealId);
    if (!["term_sheet_signed", "closing"].includes(state)) throw new DomainError("WRONG_STAGE", "Closing conditions are tracked once the term sheet is signed");
    const [c] = await tx.insert(closingConditions).values({ dealId: input.dealId, title: input.title, ownerParty: input.ownerParty, dueOn: input.dueOn ?? null, lenderOrgId: input.lenderOrgId ?? null, createdBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "closing.condition_added", entityType: "deal", entityId: input.dealId, after: { title: input.title, ownerParty: input.ownerParty, dueOn: input.dueOn ?? null } });
    return c!;
  });
}

export async function closeClosingCondition(ctx: RequestContext, input: { conditionId: string; status: "met" | "waived"; note?: string }) {
  if (input.status === "waived" && (input.note ?? "").trim().length < 10) throw new DomainError("REASON_REQUIRED", "Say why the condition is waived (at least 10 characters)");
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    const [c] = await tx.select().from(closingConditions).where(eq(closingConditions.id, input.conditionId)).for("update");
    if (!c || c.status !== "open") throw new DomainError("NOT_OPEN", "This condition is not open");
    await tx.update(closingConditions).set({ status: input.status, note: input.note?.trim() ?? null, closedBy: ctx.principal.userId, closedAt: new Date() }).where(eq(closingConditions.id, c.id));
    await writeAudit(tx, actorOf(ctx), { action: `closing.condition_${input.status}`, entityType: "deal", entityId: c.dealId, after: { title: c.title, note: input.note ?? null } });
    return { ok: true };
  });
}

/** Allocations, confirmations and what is still owed, for the gate and the screens. */
async function disbursementStatus(tx: Tx, dealId: string) {
  const alloc = await tx.select({ c: commitments, name: organizations.name }).from(commitments).innerJoin(organizations, eq(organizations.id, commitments.lenderOrgId)).where(and(eq(commitments.dealId, dealId), eq(commitments.status, "firm")));
  const allocated = alloc.filter((a) => (a.c.allocatedPaise ?? 0n) > 0n);
  const confirmed = await tx.select().from(disbursements).where(eq(disbursements.dealId, dealId));
  const pending = allocated.filter((a) => !confirmed.some((d) => d.lenderId === a.c.lenderId));
  const total = confirmed.reduce((s, d) => s + d.amountPaise, 0n);
  return { allocated, confirmed, pending, totalPaise: total };
}

/** closing → disbursed: every closing condition met or waived, and every allocated lender has confirmed. No override. */
export async function closingGateTx(tx: Tx, dealId: string) {
  const open = await tx.select({ title: closingConditions.title }).from(closingConditions).where(and(eq(closingConditions.dealId, dealId), eq(closingConditions.status, "open")));
  if (open.length) throw new DomainError("CONDITIONS_OPEN", `Closing conditions still open: ${open.map((o) => o.title).join("; ")}`);
  const { deal } = await dealState(tx, dealId);
  const s = await disbursementStatus(tx, dealId);
  if (!s.allocated.length || s.pending.length || s.totalPaise !== deal.amountPaise) throw new DomainError("NOT_DISBURSED", `Waiting for disbursement confirmations from: ${s.pending.map((p) => p.name).join(", ") || "the lenders"}`);
}

const confirmSchema = z.object({ dealId: z.string().uuid(), amountRupees: z.union([z.string(), z.number()]), disbursedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reference: z.string().trim().min(4).max(60) });

/** A lender confirms it disbursed its allocated share. When the last one confirms, the fee invoice is raised. */
export async function confirmDisbursement(ctx: RequestContext, raw: z.input<typeof confirmSchema>) {
  const input = confirmSchema.parse(raw);
  const amount = rupeesToPaise(input.amountRupees);
  if (input.disbursedOn > today()) throw new DomainError("BAD_DATE", "The disbursement date cannot be in the future");
  await act(ctx, "disbursement.confirm", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [deal] = await tx.select().from(deals).where(eq(deals.id, input.dealId));
    if (!deal) throw new DomainError("NO_ACCESS", "Your organisation has no current access to this deal");
    const [mine] = await tx.select().from(commitments).where(and(eq(commitments.dealId, input.dealId), eq(commitments.lenderOrgId, ctx.principal.activeOrgId), eq(commitments.status, "firm")));
    if (!mine?.allocatedPaise) throw new DomainError("NOT_ALLOCATED", "Your organisation has no allocation on this deal");
    if (amount !== mine.allocatedPaise) throw new DomainError("AMOUNT_MISMATCH", `Your allocation is ₹${rupees(mine.allocatedPaise)}; confirm that amount`);
    const [done] = await tx.select({ id: disbursements.id }).from(disbursements).where(and(eq(disbursements.dealId, input.dealId), eq(disbursements.lenderId, mine.lenderId)));
    if (done) throw new DomainError("ALREADY_CONFIRMED", "Your disbursement is already confirmed");
    await tx.insert(disbursements).values({ dealId: input.dealId, lenderId: mine.lenderId, lenderOrgId: ctx.principal.activeOrgId, amountPaise: amount, disbursedOn: input.disbursedOn, reference: input.reference, confirmedBy: ctx.principal.userId });
    await notifyRole(tx, "finance_ops", `Disbursement confirmed on ${deal.code}`, `A lender confirmed disbursing ₹${rupees(amount)} on ${input.disbursedOn} (reference ${input.reference}).`);
    await writeAudit(tx, actorOf(ctx), { action: "disbursement.confirmed", entityType: "deal", entityId: input.dealId, after: { amountPaise: String(amount), disbursedOn: input.disbursedOn, reference: input.reference } });
  });
  const invoice = await withTenant(SYSTEM_CONTEXT, (tx) => maybeIssueInvoiceTx(tx, input.dealId));
  return { ok: true, invoiceNo: invoice?.invoiceNo ?? null };
}

/**
 * Raises the arrangement fee invoice once every allocated lender has confirmed and the confirmations
 * add up to the loan. The fee is the signed mandate letter's; GST at the configured rate.
 */
export async function maybeIssueInvoiceTx(tx: Tx, dealId: string) {
  const { deal } = await dealState(tx, dealId);
  const s = await disbursementStatus(tx, dealId);
  if (!s.allocated.length || s.pending.length || s.totalPaise !== deal.amountPaise) return null;
  const [existing] = await tx.select().from(invoices).where(and(eq(invoices.dealId, dealId), ne(invoices.status, "cancelled")));
  if (existing) return existing;
  const [letter] = await tx.select().from(mandateLetters).where(and(eq(mandateLetters.dealId, dealId), eq(mandateLetters.status, "signed"))).orderBy(desc(mandateLetters.docVersion)).limit(1);
  if (!letter) {
    await raiseException(tx, SYSTEM, { code: "NO_FEE_LETTER", severity: "high", title: `Fully disbursed but no signed mandate letter: ${deal.code}`, entityType: "deal", entityId: dealId, controlCode: "REC-02", ownerRole: "finance_ops", dedupeKey: `no_fee_letter:${dealId}` });
    return null;
  }
  const r = await rules(tx);
  const gstBps = await gstRateBps(tx);
  const base = letter.feePaise;
  const gst = bpsOf(base, gstBps);
  const year = istYear();
  // Invoice numbers must run without gaps, so one invoice is numbered at a time (a sequence could leave gaps).
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('invoice_no'))`);
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(invoices).where(sql`invoice_no like ${`INV-${year}-%`}`);
  const invoiceNo = `INV-${year}-${String(n + 1).padStart(4, "0")}`;
  const [borrower] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, deal.borrowerOrgId));
  const dueOn = addDays(r.invoice_due_days);
  const body = [
    `Tax invoice ${invoiceNo}`,
    `To: ${borrower?.name ?? ""}`,
    `For: arrangement fee on ${deal.code} ${deal.name}, ₹${rupees(deal.amountPaise)} fully disbursed, per mandate letter version ${letter.docVersion} (${letter.feeBps / 100}%).`,
    `Fee: ₹${rupees(base)}`,
    `GST at ${gstBps / 100}%: ₹${rupees(gst)}`,
    `Total: ₹${rupees(base + gst)}`,
    `Due by ${dueOn}. Synthetic proof of concept; not a tax document.`,
  ].join("\n");
  const [inv] = await tx.insert(invoices).values({ invoiceNo, dealId, borrowerOrgId: deal.borrowerOrgId, mandateLetterId: letter.id, feeBps: letter.feeBps, basePaise: base, gstRateBps: gstBps, gstPaise: gst, totalPaise: base + gst, dueOn, body, sha256: sha256(body) }).returning();
  await notifyOrg(tx, deal.borrowerOrgId, `Invoice ${invoiceNo} for ${deal.code}`, `Your loan is fully disbursed. Our arrangement fee invoice for ₹${rupees(base + gst)} including GST is in the portal and is due by ${dueOn}.`, "borrower_admin");
  await notifyRole(tx, "finance_ops", `Invoice ${invoiceNo} raised`, `Raised automatically on full disbursement of ${deal.code}: ₹${rupees(base + gst)} including GST.`);
  await writeAudit(tx, { userId: null, orgId: null }, { action: "invoice.issued", entityType: "invoice", entityId: inv!.id, after: { invoiceNo, dealId, basePaise: String(base), gstPaise: String(gst), totalPaise: String(base + gst), mandateLetterId: letter.id } });
  return inv!;
}

const receiptSchema = z.object({ invoiceId: z.string().uuid(), amountRupees: z.union([z.string(), z.number()]), receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reference: z.string().trim().min(4).max(60) });

export async function recordReceipt(ctx: RequestContext, raw: z.input<typeof receiptSchema>) {
  const input = receiptSchema.parse(raw);
  const amount = rupeesToPaise(input.amountRupees);
  if (amount <= 0n) throw new DomainError("INVALID", "Enter the amount received");
  return act(ctx, "invoice.manage", {}, async (tx) => {
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, input.invoiceId)).for("update");
    if (!inv || inv.status === "cancelled") throw new DomainError("NOT_FOUND", "Invoice not found");
    if (input.receivedOn > today()) throw new DomainError("BAD_DATE", "The date received cannot be in the future");
    const [{ before } = { before: "0" }] = await tx.select({ before: sql<string>`coalesce(sum(amount_paise), 0)::text` }).from(receipts).where(eq(receipts.invoiceId, inv.id));
    const outstanding = inv.totalPaise - BigInt(before);
    if (outstanding <= 0n) throw new DomainError("ALREADY_PAID", "This invoice is already paid in full");
    if (amount > outstanding) throw new DomainError("OVERPAID", `That is more than the ₹${rupees(outstanding)} still due on this invoice`);
    await tx.insert(receipts).values({ invoiceId: inv.id, amountPaise: amount, receivedOn: input.receivedOn, reference: input.reference, recordedBy: ctx.principal.userId });
    const [{ s } = { s: "0" }] = await tx.select({ s: sql<string>`coalesce(sum(amount_paise), 0)::text` }).from(receipts).where(eq(receipts.invoiceId, inv.id));
    const paid = BigInt(s) >= inv.totalPaise;
    if (paid && inv.status !== "paid") await tx.update(invoices).set({ status: "paid" }).where(eq(invoices.id, inv.id));
    await writeAudit(tx, actorOf(ctx), { action: "receipt.recorded", entityType: "invoice", entityId: inv.id, after: { amountPaise: String(amount), receivedOn: input.receivedOn, reference: input.reference, paid } });
    return { paid, receivedPaise: s };
  });
}

// ---------------------------------------------------------------- payees and bank accounts

export interface PennyDropAdapter {
  verify(accountNumber: string, ifsc: string): Promise<{ ok: boolean; nameAtBank: string | null }>;
}
/** Test penny drop: accounts ending 0000 belong to someone else; ending 9999 cannot be reached. */
export const MockPennyDrop = (holder: string): PennyDropAdapter => ({
  async verify(acc) {
    if (acc.endsWith("9999")) return { ok: false, nameAtBank: null };
    return { ok: true, nameAtBank: acc.endsWith("0000") ? "UNRELATED TRADERS" : holder.toUpperCase() };
  },
});

const STOP = new Set(["pvt", "private", "ltd", "limited", "llp", "m/s", "ms", "and", "the", "co", "synthetic"]);
const tokens = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((t) => t && !STOP.has(t)));
/** Name match as the share of words in common (0 to 100). */
export function nameMatchPct(a: string, b: string) {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  const common = [...x].filter((t) => y.has(t)).length;
  return Math.round((common / new Set([...x, ...y]).size) * 100);
}

export async function addPayee(ctx: RequestContext, input: { orgId?: string; name: string; kind?: "referral_partner" | "other" }) {
  if (input.name.trim().length < 3) throw new DomainError("INVALID", "Enter the payee's name");
  return act(ctx, "bank_account.change", {}, async (tx) => {
    if (input.orgId) {
      const [exists] = await tx.select({ id: payees.id }).from(payees).where(eq(payees.orgId, input.orgId));
      if (exists) throw new DomainError("EXISTS", "This organisation is already a payee");
    }
    const [p] = await tx.insert(payees).values({ orgId: input.orgId ?? null, name: input.name.trim(), kind: input.kind ?? "referral_partner", createdBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "payee.added", entityType: "payee", entityId: p!.id, after: { name: p!.name, orgId: p!.orgId } });
    return p!;
  });
}

const accountSchema = z.object({
  payeeId: z.string().uuid(),
  holderName: z.string().trim().min(3).max(120),
  accountNumber: z.string().trim().regex(/^\d{9,18}$/, "Account numbers are 9 to 18 digits"),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "IFSC looks like ABCD0123456"),
});

/** Adds a bank account and runs the penny drop. It stays unusable until a second person records the call-back. */
export async function addBankAccount(ctx: RequestContext, raw: z.input<typeof accountSchema>, penny: PennyDropAdapter = MockPennyDrop(raw.holderName)) {
  const input = accountSchema.parse(raw);
  const check = await penny.verify(input.accountNumber, input.ifsc);
  return act(ctx, "bank_account.change", {}, async (tx) => {
    const [payee] = await tx.select().from(payees).where(eq(payees.id, input.payeeId));
    if (!payee) throw new DomainError("NOT_FOUND", "Payee not found");
    const r = await rules(tx);
    const pct = check.nameAtBank ? nameMatchPct(input.holderName, check.nameAtBank) : 0;
    const status = !check.ok ? "pending" : pct >= r.penny_name_match_pct ? "penny_verified" : "name_mismatch";
    const c = getFieldCrypto();
    const [a] = await tx
      .insert(bankAccounts)
      .values({ payeeId: payee.id, holderName: input.holderName, accountEnc: await c.encrypt(input.accountNumber), accountHash: c.lookupHash(input.accountNumber), accountLast4: input.accountNumber.slice(-4), ifsc: input.ifsc, status, pennyName: check.nameAtBank, nameMatchPct: pct, pennyCheckedAt: new Date(), addedBy: ctx.principal.userId })
      .returning();
    if (status === "name_mismatch") await raiseException(tx, actorOf(ctx), { code: "BANK_NAME_MISMATCH", severity: "medium", title: `Bank account name does not match the payee: ${payee.name}`, entityType: "bank_account", entityId: a!.id, controlCode: "SOD-01", ownerRole: "risk_compliance", dedupeKey: `bank_name:${a!.id}` });
    await writeAudit(tx, actorOf(ctx), { action: "bank_account.added", entityType: "bank_account", entityId: a!.id, after: { payeeId: payee.id, last4: a!.accountLast4, ifsc: a!.ifsc, status, nameMatchPct: pct } });
    return { id: a!.id, status, nameMatchPct: pct, nameAtBank: check.nameAtBank };
  });
}

/** A second person records the call-back to the payee; only then can payouts use the account. */
export async function confirmBankAccountCallback(ctx: RequestContext, input: { bankAccountId: string; note: string }) {
  if (input.note.trim().length < 10) throw new DomainError("REASON_REQUIRED", "Record who you called and on which number (at least 10 characters)");
  return act(ctx, "bank_account.change", {}, async (tx) => {
    const [a] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, input.bankAccountId)).for("update");
    if (!a) throw new DomainError("NOT_FOUND", "Account not found");
    if (a.addedBy === ctx.principal.userId) throw new DomainError("SOD", "You added this account, so someone else must make the call-back");
    if (a.status !== "penny_verified") throw new DomainError("NOT_VERIFIED", a.status === "active" ? "Already confirmed" : "The penny drop has not matched the payee's name");
    await tx.update(bankAccounts).set({ status: "replaced" }).where(and(eq(bankAccounts.payeeId, a.payeeId), eq(bankAccounts.status, "active")));
    await tx.update(bankAccounts).set({ status: "active", callbackBy: ctx.principal.userId, callbackAt: new Date(), callbackNote: input.note.trim() }).where(eq(bankAccounts.id, a.id));
    await writeAudit(tx, actorOf(ctx), { action: "bank_account.callback_confirmed", entityType: "bank_account", entityId: a.id, after: { note: input.note.trim() } });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- referral payouts

/** Disbursed deals that came from a partner with an accepted agreement and have no payout yet. */
async function payoutCandidatesTx(tx: Tx) {
  const rows = await tx
    .select({ deal: deals, lead: leads, partner: referralPartners, partnerName: organizations.name })
    .from(leads)
    .innerJoin(deals, eq(deals.id, leads.dealId))
    .innerJoin(referralPartners, eq(referralPartners.id, leads.partnerId))
    .innerJoin(organizations, eq(organizations.id, referralPartners.orgId));
  const r = await rules(tx);
  const out = [];
  for (const row of rows) {
    const s = await disbursementStatus(tx, row.deal.id);
    if (!s.allocated.length || s.pending.length || s.totalPaise !== row.deal.amountPaise) continue;
    const [agreement] = await tx.select({ id: referralAgreements.id }).from(referralAgreements).where(and(eq(referralAgreements.partnerId, row.partner.id), eq(referralAgreements.status, "accepted")));
    if (!agreement) continue;
    const [payee] = await tx.select().from(payees).where(eq(payees.orgId, row.partner.orgId));
    const [existing] = payee ? await tx.select({ id: payouts.id }).from(payouts).where(and(eq(payouts.dealId, row.deal.id), eq(payouts.payeeId, payee.id), ne(payouts.status, "rejected"))) : [];
    if (existing) continue;
    const gross = bpsOf(row.deal.amountPaise, row.partner.feeBps);
    const tds = bpsOf(gross, r.tds_bps);
    out.push({ dealId: row.deal.id, dealCode: row.deal.code, partnerName: row.partnerName, partnerOrgId: row.partner.orgId, feeBps: row.partner.feeBps, grossPaise: gross, tdsBps: r.tds_bps, tdsPaise: tds, netPaise: gross - tds, payeeId: payee?.id ?? null });
  }
  return out;
}

export async function createReferralPayout(ctx: RequestContext, input: { dealId: string }) {
  return act(ctx, "payout.create", {}, async (tx) => {
    const c = (await payoutCandidatesTx(tx)).find((x) => x.dealId === input.dealId);
    if (!c) throw new DomainError("NOT_DUE", "No referral fee is due on this deal (not fully disbursed, no accepted partner agreement, or already created)");
    // Role review CMP-5: a partner is identity-checked and screened before it can be paid.
    const [partner] = await tx.select({ kycStatus: referralPartners.kycStatus }).from(referralPartners).where(eq(referralPartners.orgId, c.partnerOrgId));
    if (partner?.kycStatus !== "verified") throw new DomainError("PARTNER_NOT_VERIFIED", `${c.partnerName} has not passed its identity check and screening yet; risk and compliance records it under Partners`);
    if (!c.payeeId) throw new DomainError("NO_PAYEE", `Add ${c.partnerName} as a payee with a confirmed bank account first`);
    const [acct] = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.payeeId, c.payeeId), eq(bankAccounts.status, "active")));
    if (!acct) throw new DomainError("NO_ACCOUNT", "The payee has no confirmed bank account");
    const r = await rules(tx);
    const [p] = await tx
      .insert(payouts)
      .values({ payeeId: c.payeeId, bankAccountId: acct.id, dealId: c.dealId, kind: "referral_fee", grossPaise: c.grossPaise, tdsBps: c.tdsBps, tdsPaise: c.tdsPaise, netPaise: c.netPaise, approvalsNeeded: c.grossPaise > BigInt(r.payout_dual_approval_above_paise) ? 2 : 1, createdBy: ctx.principal.userId })
      .returning();
    await writeAudit(tx, actorOf(ctx), { action: "payout.created", entityType: "payout", entityId: p!.id, after: { dealId: c.dealId, grossPaise: String(c.grossPaise), tdsPaise: String(c.tdsPaise), netPaise: String(c.netPaise), approvalsNeeded: p!.approvalsNeeded } });
    return p!;
  });
}

async function payoutFacts(tx: Tx, payoutId: string) {
  const [p] = await tx.select().from(payouts).where(eq(payouts.id, payoutId));
  if (!p) throw new DomainError("NOT_FOUND", "Payout not found");
  const [a] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, p.bankAccountId));
  return { createdBy: p.createdBy, bankAccountChangedBy: [a!.addedBy] };
}

/** A checker approves: never the maker, never whoever added the account; larger payouts need two checkers. */
export async function approvePayout(ctx: RequestContext, input: { payoutId: string; note?: string }) {
  return act(ctx, "payout.approve", (tx) => payoutFacts(tx, input.payoutId), async (tx) => {
    const [p] = await tx.select().from(payouts).where(eq(payouts.id, input.payoutId)).for("update");
    if (p!.status !== "pending_approval") throw new DomainError("CLOSED", "This payout is not waiting for approval");
    const approvals = p!.approvals as { userId: string; at: string; note: string | null }[];
    if (approvals.some((a) => a.userId === ctx.principal.userId)) throw new DomainError("ALREADY_APPROVED", "You have already approved this payout; a different checker must approve it too");
    const next = [...approvals, { userId: ctx.principal.userId, at: new Date().toISOString(), note: input.note ?? null }];
    const status = next.length >= p!.approvalsNeeded ? "approved" : "pending_approval";
    await tx.update(payouts).set({ approvals: next, status }).where(eq(payouts.id, p!.id));
    await writeAudit(tx, actorOf(ctx), { action: "payout.approved", entityType: "payout", entityId: p!.id, after: { approvals: next.length, needed: p!.approvalsNeeded, status } });
    return { status, approvals: next.length, needed: p!.approvalsNeeded };
  });
}

export async function rejectPayout(ctx: RequestContext, input: { payoutId: string; reason: string }) {
  if (input.reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Say why");
  return act(ctx, "payout.approve", (tx) => payoutFacts(tx, input.payoutId), async (tx) => {
    const [p] = await tx.select().from(payouts).where(eq(payouts.id, input.payoutId)).for("update");
    if (p!.status !== "pending_approval") throw new DomainError("CLOSED", "This payout is not waiting for approval");
    await tx.update(payouts).set({ status: "rejected", rejectReason: input.reason.trim() }).where(eq(payouts.id, p!.id));
    await writeAudit(tx, actorOf(ctx), { action: "payout.rejected", entityType: "payout", entityId: p!.id, after: { reason: input.reason.trim() } });
    return { ok: true };
  });
}

/** Writes every approved payout into one bank batch file (CSV), kept write-once with its fingerprint. */
export async function exportPayoutBatch(ctx: RequestContext) {
  return act(ctx, "payout.approve", { noSubject: true }, async (tx) => {
    // Lock the approved payouts, so two exports at once (a double click, two people) cannot put the
    // same payouts in two bank files: the second waits, then finds them already exported.
    const rows = await tx
      .select({ p: payouts, a: bankAccounts, payee: payees })
      .from(payouts)
      .innerJoin(bankAccounts, eq(bankAccounts.id, payouts.bankAccountId))
      .innerJoin(payees, eq(payees.id, payouts.payeeId))
      .where(eq(payouts.status, "approved"))
      .for("update", { of: payouts });
    if (!rows.length) throw new DomainError("NONE", "No approved payouts to export");
    const c = getFieldCrypto();
    const lines = ["payee,account_holder,account_number,ifsc,amount_inr,reference"];
    let total = 0n;
    for (const r of rows) {
      if (r.a.status !== "active") throw new DomainError("ACCOUNT_CHANGED", `The bank account for ${r.payee.name} is no longer the confirmed one; reject and recreate the payout`);
      lines.push([csvCell(r.payee.name), csvCell(r.a.holderName), await c.decrypt(r.a.accountEnc), r.a.ifsc, rupees(r.p.netPaise), csvCell(`PAYOUT-${r.p.id.slice(0, 8)}`)].join(","));
      total += r.p.netPaise;
    }
    const body = new TextEncoder().encode(lines.join("\n") + "\n");
    const filename = `payouts-${istDate()}-${crypto.randomUUID().slice(0, 6)}.csv`;
    const key = `payout-batches/${filename}`;
    const stored = await getStorage().put(key, body, { contentType: "text/csv", writeOnce: true });
    const [b] = await tx.insert(payoutBatches).values({ filename, storageKey: key, sha256: stored.sha256, count: rows.length, totalPaise: total, exportedBy: ctx.principal.userId }).returning();
    const moved = await tx
      .update(payouts)
      .set({ status: "exported", batchId: b!.id })
      .where(and(inArray(payouts.id, rows.map((r) => r.p.id)), eq(payouts.status, "approved")))
      .returning({ id: payouts.id });
    if (moved.length !== rows.length) throw new DomainError("STALE", "Some of these payouts were exported at the same time by someone else. Refresh and try again.");
    await writeAudit(tx, actorOf(ctx), { action: "payout.batch_exported", entityType: "payout_batch", entityId: b!.id, after: { count: rows.length, totalPaise: String(total), sha256: stored.sha256 } });
    return b!;
  });
}

export async function readPayoutBatch(ctx: RequestContext, batchId: string) {
  return act(ctx, "payout.approve", { noSubject: true }, async (tx) => {
    const [b] = await tx.select().from(payoutBatches).where(eq(payoutBatches.id, batchId));
    if (!b) throw new DomainError("NOT_FOUND", "Batch not found");
    await writeAudit(tx, actorOf(ctx), { action: "payout.batch_downloaded", entityType: "payout_batch", entityId: b.id });
    return { bytes: await getStorage().get(b.storageKey), filename: b.filename };
  });
}

// ---------------------------------------------------------------- reconciliation

/** "Run reconciliation now" from the finance page: needs recon.run, is audited, then runs the job. */
export async function runReconciliationNow(ctx: RequestContext) {
  await act(ctx, "recon.run", {}, (tx) => writeAudit(tx, actorOf(ctx), { action: "recon.run_requested", entityType: "job", entityId: "finance.reconcile" }));
  const out = await runJob("finance.reconcile", { triggeredBy: ctx.principal.userId });
  if (out.status !== "succeeded") throw new DomainError("JOB_FAILED", "The reconciliation run failed. Admin > Health shows the error.");
  return out;
}

type Break = { kind: string; dealId: string | null; code: string; detail: Record<string, unknown> };

/** REC-01, REC-02 and REC-03, three-way: disbursements against invoices against receipts; payouts against disbursed deals and tax. */
export async function reconcileTx(tx: Tx) {
  const r = await rules(tx);
  const found: Break[] = [];
  const disbursedDeals = await tx.selectDistinct({ dealId: disbursements.dealId }).from(disbursements);
  for (const { dealId } of disbursedDeals) {
    const { deal } = await dealState(tx, dealId);
    const s = await disbursementStatus(tx, dealId);
    const full = s.allocated.length > 0 && s.pending.length === 0 && s.totalPaise === deal.amountPaise;
    const [inv] = await tx.select().from(invoices).where(and(eq(invoices.dealId, dealId), ne(invoices.status, "cancelled")));
    if (full && !inv) found.push({ kind: "disbursement_invoice_receipt", dealId, code: "MISSING_INVOICE", detail: { deal: deal.code, disbursedPaise: String(s.totalPaise) } });
    if (inv) {
      const [letter] = await tx.select().from(mandateLetters).where(eq(mandateLetters.id, inv.mandateLetterId));
      const expected = letter ? letter.feePaise + bpsOf(letter.feePaise, inv.gstRateBps) : null;
      if (expected === null || expected !== inv.totalPaise) found.push({ kind: "disbursement_invoice_receipt", dealId, code: "INVOICE_NOT_FEE_LETTER", detail: { deal: deal.code, invoice: inv.invoiceNo, invoicePaise: String(inv.totalPaise), expectedPaise: expected === null ? null : String(expected) } });
      const [{ s: got } = { s: "0" }] = await tx.select({ s: sql<string>`coalesce(sum(amount_paise), 0)::text` }).from(receipts).where(eq(receipts.invoiceId, inv.id));
      if (BigInt(got) < inv.totalPaise && inv.dueOn < today()) found.push({ kind: "disbursement_invoice_receipt", dealId, code: "MISSING_RECEIPT", detail: { deal: deal.code, invoice: inv.invoiceNo, duePaise: String(inv.totalPaise), receivedPaise: got, dueOn: inv.dueOn } });
      if (BigInt(got) > inv.totalPaise) found.push({ kind: "disbursement_invoice_receipt", dealId, code: "OVERPAID", detail: { deal: deal.code, invoice: inv.invoiceNo, receivedPaise: got } });
    }
  }
  const allPayouts = await tx.select({ p: payouts, payee: payees }).from(payouts).innerJoin(payees, eq(payees.id, payouts.payeeId)).where(ne(payouts.status, "rejected"));
  for (const { p, payee } of allPayouts) {
    if (!p.dealId) continue;
    const { deal } = await dealState(tx, p.dealId);
    const s = await disbursementStatus(tx, p.dealId);
    if (!(s.allocated.length > 0 && s.pending.length === 0 && s.totalPaise === deal.amountPaise)) found.push({ kind: "referral_payouts", dealId: p.dealId, code: "PAYOUT_NOT_DISBURSED", detail: { deal: deal.code, payout: p.id } });
    if (p.tdsPaise !== bpsOf(p.grossPaise, p.tdsBps) || p.tdsBps !== r.tds_bps) found.push({ kind: "referral_payouts", dealId: p.dealId, code: "TDS_MISMATCH", detail: { deal: deal.code, payout: p.id, tdsPaise: String(p.tdsPaise), tdsBps: p.tdsBps, configuredBps: r.tds_bps } });
    const [lead] = await tx.select({ partnerOrgId: leads.partnerOrgId }).from(leads).where(eq(leads.dealId, p.dealId));
    if (!lead || lead.partnerOrgId !== payee.orgId) found.push({ kind: "referral_payouts", dealId: p.dealId, code: "PAYEE_NOT_REFERRER", detail: { deal: deal.code, payout: p.id } });
  }
  // REC-01: every deal past "Mandated" has a signed mandate letter.
  const pastMandate = (await tx.execute(sql`select d.id, d.code from deals d join workflow_instances w on w.entity_type = 'deal' and w.entity_id = d.id
    where w.state not in ('lead', 'qualified', 'withdrawn') and not (w.state = 'declined' and not exists (select 1 from workflow_transitions t where t.instance_id = w.id and t.to_state = 'mandated'))`)).rows as { id: string; code: string }[];
  for (const d of pastMandate) {
    const [signed] = await tx.select({ id: mandateLetters.id }).from(mandateLetters).where(and(eq(mandateLetters.dealId, d.id), eq(mandateLetters.status, "signed")));
    if (!signed) found.push({ kind: "deal_mandate", dealId: d.id, code: "MISSING_MANDATE", detail: { deal: d.code } });
  }
  const results: Record<string, { checked: number; breaks: number }> = {};
  for (const kind of ["deal_mandate", "disbursement_invoice_receipt", "referral_payouts"]) {
    const mine = found.filter((b) => b.kind === kind);
    const checked = kind === "referral_payouts" ? allPayouts.length : kind === "deal_mandate" ? pastMandate.length : disbursedDeals.length;
    const [run] = await tx.insert(reconRuns).values({ kind, checked, breaks: mine.length }).returning();
    const control = kind === "referral_payouts" ? "REC-03" : kind === "deal_mandate" ? "REC-01" : "REC-02";
    // Breaks that no longer occur are resolved by this run.
    const open = await tx.select().from(reconBreaks).where(and(eq(reconBreaks.kind, kind), eq(reconBreaks.status, "open")));
    for (const o of open) if (!mine.some((b) => b.dealId === o.dealId && b.code === o.code)) await tx.update(reconBreaks).set({ status: "resolved", resolvedNote: "No longer found by the reconciliation", resolvedAt: new Date() }).where(eq(reconBreaks.id, o.id));
    let exceptionId: string | null = null;
    for (const b of mine) {
      if (open.some((o) => o.dealId === b.dealId && o.code === b.code)) continue;
      const { exception } = await raiseException(tx, SYSTEM, { code: `RECON_${b.code}`, severity: b.code === "MISSING_RECEIPT" ? "medium" : "high", title: `Reconciliation break: ${b.code.toLowerCase().replace(/_/g, " ")} (${String(b.detail.deal ?? "")})`, entityType: "deal", entityId: b.dealId, detail: b.detail, controlCode: control, ownerRole: "finance_ops", dedupeKey: `recon:${b.code}:${b.dealId}` });
      exceptionId = exception.id;
      await tx.insert(reconBreaks).values({ runId: run!.id, kind, dealId: b.dealId, code: b.code, detail: b.detail, exceptionId: exception.id });
    }
    await recordControlRun(tx, { controlCode: control, result: mine.length ? "fail" : "pass", kind: "automated", notes: `${checked} checked, ${mine.length} break(s)`, exceptionId });
    results[kind] = { checked, breaks: mine.length };
  }
  return results;
}

defineJob("finance.reconcile", "Reconcile deals against signed mandates, disbursements against invoices and receipts, and referral payouts against disbursed deals and tax (REC-01, REC-02, REC-03)", async (tx) => reconcileTx(tx));

export async function resolveReconBreak(ctx: RequestContext, input: { breakId: string; note: string }) {
  if (input.note.trim().length < 10) throw new DomainError("REASON_REQUIRED", "Explain how the break was resolved (at least 10 characters)");
  return act(ctx, "recon.run", {}, async (tx) => {
    const [b] = await tx.select().from(reconBreaks).where(eq(reconBreaks.id, input.breakId)).for("update");
    if (!b || b.status !== "open") throw new DomainError("NOT_OPEN", "This break is not open");
    await tx.update(reconBreaks).set({ status: "resolved", resolvedBy: ctx.principal.userId, resolvedNote: input.note.trim(), resolvedAt: new Date() }).where(eq(reconBreaks.id, b.id));
    await writeAudit(tx, actorOf(ctx), { action: "recon.break_resolved", entityType: "recon_break", entityId: b.id, after: { code: b.code, note: input.note.trim() } });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- views

export async function closingView(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    const { deal, state } = await dealState(tx, dealId);
    const conditions = await tx.select({ c: closingConditions, lender: organizations.name }).from(closingConditions).leftJoin(organizations, eq(organizations.id, closingConditions.lenderOrgId)).where(eq(closingConditions.dealId, dealId)).orderBy(closingConditions.createdAt);
    const s = await disbursementStatus(tx, dealId);
    const [inv] = await tx.select().from(invoices).where(and(eq(invoices.dealId, dealId), ne(invoices.status, "cancelled")));
    const recs = inv ? await tx.select().from(receipts).where(eq(receipts.invoiceId, inv.id)) : [];
    return { deal, state, conditions, ...s, invoice: inv ?? null, receipts: recs };
  });
}

export async function financeView(ctx: RequestContext) {
  return read(ctx, "invoice.manage", async (tx) => {
    const inv = await tx.select({ i: invoices, code: deals.code, borrower: organizations.name }).from(invoices).innerJoin(deals, eq(deals.id, invoices.dealId)).innerJoin(organizations, eq(organizations.id, invoices.borrowerOrgId)).orderBy(desc(invoices.issuedAt));
    const rec = await tx.select().from(receipts);
    const payeeRows = await tx.select().from(payees).orderBy(payees.name);
    const accounts = await tx.select({ id: bankAccounts.id, payeeId: bankAccounts.payeeId, holderName: bankAccounts.holderName, last4: bankAccounts.accountLast4, ifsc: bankAccounts.ifsc, status: bankAccounts.status, nameMatchPct: bankAccounts.nameMatchPct, pennyName: bankAccounts.pennyName, addedBy: bankAccounts.addedBy, callbackBy: bankAccounts.callbackBy, callbackNote: bankAccounts.callbackNote, createdAt: bankAccounts.createdAt }).from(bankAccounts).orderBy(desc(bankAccounts.createdAt));
    const pays = await tx.select({ p: payouts, payee: payees.name, code: deals.code }).from(payouts).innerJoin(payees, eq(payees.id, payouts.payeeId)).leftJoin(deals, eq(deals.id, payouts.dealId)).orderBy(desc(payouts.createdAt));
    const batches = await tx.select().from(payoutBatches).orderBy(desc(payoutBatches.exportedAt));
    const breaks = await tx.select({ b: reconBreaks, code: deals.code }).from(reconBreaks).leftJoin(deals, eq(deals.id, reconBreaks.dealId)).where(eq(reconBreaks.status, "open")).orderBy(desc(reconBreaks.createdAt));
    const [lastRun] = await tx.select().from(reconRuns).orderBy(desc(reconRuns.ranAt)).limit(1);
    const partners = await tx.select({ orgId: referralPartners.orgId, name: organizations.name }).from(referralPartners).innerJoin(organizations, eq(organizations.id, referralPartners.orgId));
    return { invoices: inv, receipts: rec, payees: payeeRows, accounts, payouts: pays, batches, breaks, lastRun: lastRun ?? null, candidates: await payoutCandidatesTx(tx), partners };
  });
}

/** The borrower's own invoices and closing conditions. */
export async function borrowerFinance(ctx: RequestContext) {
  return read(ctx, "task.view", async (tx) => {
    const inv = await tx.select().from(invoices).where(eq(invoices.borrowerOrgId, ctx.principal.activeOrgId)).orderBy(desc(invoices.issuedAt));
    const conds = await tx.select().from(closingConditions).innerJoin(deals, eq(deals.id, closingConditions.dealId)).where(eq(deals.borrowerOrgId, ctx.principal.activeOrgId));
    return { invoices: inv, conditions: conds.map((c) => ({ ...c.closing_conditions, dealCode: c.deals.code })) };
  });
}

/** The lender's closing view inside its deal room: its conditions, allocation and confirmation. */
export async function lenderClosing(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal_room.view", async (tx) => {
    const conditions = await tx.select().from(closingConditions).where(eq(closingConditions.dealId, dealId)).orderBy(closingConditions.createdAt);
    const [mine] = await tx.select().from(commitments).where(and(eq(commitments.dealId, dealId), eq(commitments.lenderOrgId, ctx.principal.activeOrgId)));
    const [confirmed] = await tx.select().from(disbursements).where(and(eq(disbursements.dealId, dealId), eq(disbursements.lenderOrgId, ctx.principal.activeOrgId)));
    // Lenders cannot read workflow records; the stage is read as the platform once the lender's own view shows the deal.
    const [visible] = await tx.select({ id: deals.id }).from(deals).where(eq(deals.id, dealId));
    const w = visible ? (await withTenant(SYSTEM_CONTEXT, (t) => t.select({ state: workflowInstances.state }).from(workflowInstances).where(and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, dealId)))))[0] : undefined;
    return { conditions, allocatedPaise: mine?.status === "firm" ? (mine.allocatedPaise ?? null) : null, confirmed: confirmed ?? null, state: w?.state ?? null };
  });
}
