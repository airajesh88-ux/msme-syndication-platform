import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, paise } from "./columns";
import { organizations } from "./platform";
import { lenders } from "./lenders";
import { deals } from "./workflow";

/** Closing conditions per deal (and optionally per lender), with owner and due date (M11). */
export const closingConditions = pgTable(
  "closing_conditions",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    lenderOrgId: uuid("lender_org_id").references(() => organizations.id),
    title: text("title").notNull(),
    ownerParty: text("owner_party").notNull(), // borrower | arranger | lender
    dueOn: text("due_on"),
    status: text("status").notNull().default("open"), // open | met | waived
    note: text("note"),
    closedBy: uuid("closed_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("closing_conditions_deal_idx").on(t.dealId), check("closing_conditions_status", sql`${t.status} in ('open','met','waived')`)],
);

/** A lender's confirmation that it disbursed its share. The arranger never receives loan money. */
export const disbursements = pgTable(
  "disbursements",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    lenderId: uuid("lender_id").notNull().references(() => lenders.id),
    lenderOrgId: uuid("lender_org_id").notNull().references(() => organizations.id),
    amountPaise: paise("amount_paise").notNull(),
    disbursedOn: text("disbursed_on").notNull(),
    reference: text("reference").notNull(),
    confirmedBy: uuid("confirmed_by").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("disbursements_once").on(t.dealId, t.lenderId), check("disbursements_positive", sql`${t.amountPaise} > 0`)],
);

/** Arrangement fee invoices with GST, raised from the signed mandate letter's terms. */
export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    invoiceNo: text("invoice_no").notNull().unique(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    borrowerOrgId: uuid("borrower_org_id").notNull().references(() => organizations.id),
    mandateLetterId: uuid("mandate_letter_id").notNull(),
    feeBps: integer("fee_bps").notNull(),
    basePaise: paise("base_paise").notNull(),
    gstRateBps: integer("gst_rate_bps").notNull(),
    gstPaise: paise("gst_paise").notNull(),
    totalPaise: paise("total_paise").notNull(),
    dueOn: text("due_on").notNull(),
    status: text("status").notNull().default("issued"), // issued | paid | cancelled
    body: text("body").notNull(),
    sha256: text("sha256").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("invoices_one_per_deal").on(t.dealId).where(sql`status <> 'cancelled'`), check("invoices_total", sql`${t.totalPaise} = ${t.basePaise} + ${t.gstPaise}`)],
);

export const receipts = pgTable("receipts", {
  id: id(),
  invoiceId: uuid("invoice_id").notNull().references(() => invoices.id),
  amountPaise: paise("amount_paise").notNull(),
  receivedOn: text("received_on").notNull(),
  reference: text("reference").notNull(),
  recordedBy: uuid("recorded_by").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Someone the arranger pays (in the PoC, referral partners). */
export const payees = pgTable("payees", {
  id: id(),
  orgId: uuid("org_id").references(() => organizations.id),
  name: text("name").notNull(),
  kind: text("kind").notNull(), // referral_partner | other
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A payee's bank account. It becomes usable only after a penny-drop name match and a call-back
 * confirmation recorded by a different person from the one who added it (SPEC 6.5).
 */
export const bankAccounts = pgTable(
  "bank_accounts",
  {
    id: id(),
    payeeId: uuid("payee_id").notNull().references(() => payees.id),
    holderName: text("holder_name").notNull(),
    accountEnc: text("account_enc").notNull(),
    accountHash: text("account_hash").notNull(),
    accountLast4: text("account_last4").notNull(),
    ifsc: text("ifsc").notNull(),
    status: text("status").notNull().default("pending"), // pending | name_mismatch | penny_verified | active | replaced
    pennyName: text("penny_name"),
    nameMatchPct: integer("name_match_pct"),
    pennyCheckedAt: timestamp("penny_checked_at", { withTimezone: true }),
    addedBy: uuid("added_by").notNull(),
    callbackBy: uuid("callback_by"),
    callbackAt: timestamp("callback_at", { withTimezone: true }),
    callbackNote: text("callback_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bank_accounts_payee_idx").on(t.payeeId), check("bank_accounts_callback_not_adder", sql`${t.callbackBy} is null or ${t.callbackBy} <> ${t.addedBy}`)],
);

/** Payouts (referral fees): a maker creates, different checkers approve with step-up, exported in a batch file. */
export const payouts = pgTable(
  "payouts",
  {
    id: id(),
    payeeId: uuid("payee_id").notNull().references(() => payees.id),
    bankAccountId: uuid("bank_account_id").notNull().references(() => bankAccounts.id),
    dealId: uuid("deal_id").references(() => deals.id),
    kind: text("kind").notNull(), // referral_fee
    grossPaise: paise("gross_paise").notNull(),
    tdsBps: integer("tds_bps").notNull(),
    tdsPaise: paise("tds_paise").notNull(),
    netPaise: paise("net_paise").notNull(),
    status: text("status").notNull().default("pending_approval"), // pending_approval | approved | rejected | exported
    approvalsNeeded: integer("approvals_needed").notNull().default(1),
    approvals: jsonb("approvals").notNull().default(sql`'[]'::jsonb`), // [{ userId, at, note }]
    rejectReason: text("reject_reason"),
    batchId: uuid("batch_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payouts_one_per_deal_payee").on(t.dealId, t.payeeId, t.kind).where(sql`status <> 'rejected'`),
    check("payouts_net", sql`${t.netPaise} = ${t.grossPaise} - ${t.tdsPaise}`),
    check("payouts_status", sql`${t.status} in ('pending_approval','approved','rejected','exported')`),
  ],
);

/** A payment batch file for the bank (no direct bank connection in the PoC). */
export const payoutBatches = pgTable("payout_batches", {
  id: id(),
  filename: text("filename").notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: text("sha256").notNull(),
  count: integer("count").notNull(),
  totalPaise: paise("total_paise").notNull(),
  exportedBy: uuid("exported_by").notNull(),
  exportedAt: timestamp("exported_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Reconciliation runs and their breaks (REC-02, REC-03). */
export const reconRuns = pgTable("recon_runs", {
  id: id(),
  kind: text("kind").notNull(), // disbursement_invoice_receipt | referral_payouts
  checked: integer("checked").notNull(),
  breaks: integer("breaks").notNull(),
  ranAt: timestamp("ran_at", { withTimezone: true }).notNull().defaultNow(),
});

export const reconBreaks = pgTable(
  "recon_breaks",
  {
    id: id(),
    runId: uuid("run_id").notNull().references(() => reconRuns.id),
    kind: text("kind").notNull(),
    dealId: uuid("deal_id").references(() => deals.id),
    code: text("code").notNull(),
    detail: jsonb("detail").notNull(),
    exceptionId: uuid("exception_id"),
    status: text("status").notNull().default("open"), // open | resolved
    resolvedBy: uuid("resolved_by"),
    resolvedNote: text("resolved_note"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("recon_breaks_open_idx").on(t.kind, t.status)],
);
