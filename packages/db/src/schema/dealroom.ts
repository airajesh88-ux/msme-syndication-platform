import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, paise } from "./columns";
import { organizations } from "./platform";
import { lenders } from "./lenders";
import { deals } from "./workflow";

/** One run of the matching engine for a deal: every active lender, eligible or not, with reasons (SPEC 6.4). */
export const matchRuns = pgTable("match_runs", {
  id: id(),
  dealId: uuid("deal_id").notNull().references(() => deals.id),
  round: integer("round").notNull().default(1),
  results: jsonb("results").notNull(), // [{ lenderId, lenderName, result, hard, soft, score, reasons }]
  ranBy: uuid("ran_by").notNull(),
  ranAt: timestamp("ran_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A lender on a deal's list. The borrower approves the list before any lender hears of the deal;
 * a lender first sees only the anonymous teaser, and the deal itself only after signing the NDA,
 * which opens a time-limited deal room grant.
 */
export const dealLenders = pgTable(
  "deal_lenders",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    lenderId: uuid("lender_id").notNull().references(() => lenders.id),
    lenderOrgId: uuid("lender_org_id").notNull().references(() => organizations.id),
    round: integer("round").notNull().default(1),
    status: text("status").notNull().default("shortlisted"), // shortlisted | borrower_approved | borrower_excluded | teaser_sent | nda_signed | declined | dropped
    rank: integer("rank"),
    score: integer("score"),
    reasons: jsonb("reasons").notNull().default(sql`'[]'::jsonb`),
    softGaps: jsonb("soft_gaps").notNull().default(sql`'[]'::jsonb`),
    teaser: jsonb("teaser"),
    teaserSentAt: timestamp("teaser_sent_at", { withTimezone: true }),
    grantDays: integer("grant_days").notNull().default(30),
    ndaBody: text("nda_body"),
    ndaSha256: text("nda_sha256"),
    ndaSignedBy: uuid("nda_signed_by"),
    ndaSignedName: text("nda_signed_name"),
    ndaSignedAt: timestamp("nda_signed_at", { withTimezone: true }),
    ndaSignedIp: text("nda_signed_ip"),
    borrowerDecisionBy: uuid("borrower_decision_by"),
    borrowerDecisionAt: timestamp("borrower_decision_at", { withTimezone: true }),
    borrowerNote: text("borrower_note"),
    declinedReason: text("declined_reason"),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    addedBy: uuid("added_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("deal_lenders_once").on(t.dealId, t.lenderId),
    index("deal_lenders_lender_idx").on(t.lenderOrgId),
    check("deal_lenders_status", sql`${t.status} in ('shortlisted','borrower_approved','borrower_excluded','teaser_sent','nda_signed','declined','dropped')`),
  ],
);

/** Files and generated packs shared into the deal room. */
export const dealRoomItems = pgTable(
  "deal_room_items",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    kind: text("kind").notNull(), // document | information_memorandum
    title: text("title").notNull(),
    storageKey: text("storage_key"),
    filename: text("filename"),
    contentType: text("content_type"),
    sha256: text("sha256"),
    memoVersionId: uuid("memo_version_id"),
    sharedBy: uuid("shared_by").notNull(),
    sharedAt: timestamp("shared_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [index("deal_room_items_deal_idx").on(t.dealId)],
);

/** Every lender view and download in a deal room, for non-circumvention. Append-only. */
export const dealViews = pgTable(
  "deal_views",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    lenderOrgId: uuid("lender_org_id").notNull().references(() => organizations.id),
    userId: uuid("user_id").notNull(),
    itemId: uuid("item_id"),
    action: text("action").notNull(), // open_room | download | view_teaser
    ip: text("ip"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deal_views_deal_idx").on(t.dealId, t.at)],
);

/** Lender questions, answered by the borrower through a task and released by staff to every lender on the deal. */
export const dealQuestions = pgTable(
  "deal_questions",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    lenderOrgId: uuid("lender_org_id").notNull().references(() => organizations.id),
    askedBy: uuid("asked_by").notNull(),
    question: text("question").notNull(),
    status: text("status").notNull().default("open"), // open | answered | released
    taskId: uuid("task_id"),
    answer: text("answer"),
    answeredBy: uuid("answered_by"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    releasedBy: uuid("released_by"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deal_questions_deal_idx").on(t.dealId), check("deal_questions_status", sql`${t.status} in ('open','answered','released')`)],
);

/** A lender's commitment on a deal, and the amount the arranger allocates to it. */
export const commitments = pgTable(
  "commitments",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    lenderId: uuid("lender_id").notNull().references(() => lenders.id),
    lenderOrgId: uuid("lender_org_id").notNull().references(() => organizations.id),
    amountPaise: paise("amount_paise").notNull(),
    rateBps: integer("rate_bps").notNull(),
    tenorMonths: integer("tenor_months").notNull(),
    conditions: text("conditions"),
    status: text("status").notNull(), // indicative | firm | withdrawn
    /** Why a lender withdrew a firm commitment (role review LEN-3). */
    withdrawnReason: text("withdrawn_reason"),
    allocatedPaise: paise("allocated_paise"),
    allocatedBy: uuid("allocated_by"),
    allocatedAt: timestamp("allocated_at", { withTimezone: true }),
    submittedBy: uuid("submitted_by").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("commitments_once").on(t.dealId, t.lenderId), check("commitments_status", sql`${t.status} in ('indicative','firm','withdrawn')`), check("commitments_positive", sql`${t.amountPaise} > 0`)],
);

/** Term sheets generated from the allocations; the borrower accepts one (mock e-sign). */
export const termSheets = pgTable(
  "term_sheets",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    versionNo: integer("version_no").notNull(),
    body: text("body").notNull(),
    sha256: text("sha256").notNull(),
    allocations: jsonb("allocations").notNull(),
    status: text("status").notNull().default("issued"), // issued | accepted | superseded
    issuedBy: uuid("issued_by").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedBy: uuid("accepted_by"),
    acceptedName: text("accepted_name"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedIp: text("accepted_ip"),
  },
  (t) => [uniqueIndex("term_sheets_version").on(t.dealId, t.versionNo), check("term_sheets_status", sql`${t.status} in ('issued','accepted','superseded')`)],
);

/**
 * Key fact statement (RBI digital lending rules) given to the borrower with a term sheet when the
 * platform acts as a lending service provider (config compliance.lsp_mode, role review LEG-3).
 * The borrower acknowledges it before accepting the term sheet. Body is a frozen snapshot.
 */
export const keyFactStatements = pgTable(
  "key_fact_statements",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    termSheetId: uuid("term_sheet_id").notNull().references(() => termSheets.id),
    body: jsonb("body").notNull(),
    sha256: text("sha256").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    acknowledgedBy: uuid("acknowledged_by"),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedIp: text("acknowledged_ip"),
  },
  (t) => [uniqueIndex("key_fact_statements_term_sheet").on(t.termSheetId), index("key_fact_statements_deal").on(t.dealId)],
);
