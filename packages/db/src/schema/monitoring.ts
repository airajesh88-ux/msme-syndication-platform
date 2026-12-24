import { sql } from "drizzle-orm";
import { check, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id } from "./columns";
import { organizations } from "./platform";
import { deals } from "./workflow";

/** Financial covenants on a disbursed deal, tested on every borrower submission (M12). */
export const covenants = pgTable("covenants", {
  id: id(),
  dealId: uuid("deal_id").notNull().references(() => deals.id),
  metric: text("metric").notNull(), // dscr | debt_to_ebitda | current_ratio | tol_tnw | interest_cover
  operator: text("operator").notNull(), // min | max
  threshold: doublePrecision("threshold").notNull(),
  frequency: text("frequency").notNull().default("quarterly"),
  status: text("status").notNull().default("active"), // active | retired
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check("covenants_operator", sql`${t.operator} in ('min','max')`)]);

/** A borrower's periodic submission: entered once, shared with every lender that funded the deal. */
export const borrowerSubmissions = pgTable(
  "borrower_submissions",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    borrowerOrgId: uuid("borrower_org_id").notNull().references(() => organizations.id),
    period: text("period").notNull(), // 2027-Q1
    kind: text("kind").notNull().default("quarterly_financials"),
    figures: jsonb("figures").notNull(), // rupees as strings: revenue, ebitda, interest, principal_due, total_debt, current_assets, current_liabilities, net_worth, outside_liabilities
    note: text("note"),
    submittedBy: uuid("submitted_by").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("borrower_submissions_once").on(t.dealId, t.period, t.kind)],
);

export const covenantTests = pgTable(
  "covenant_tests",
  {
    id: id(),
    covenantId: uuid("covenant_id").notNull().references(() => covenants.id),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    period: text("period").notNull(),
    value: doublePrecision("value"),
    result: text("result").notNull(), // pass | breach | no_data
    submissionId: uuid("submission_id"),
    alertId: uuid("alert_id"),
    testedAt: timestamp("tested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("covenant_tests_once").on(t.covenantId, t.period)],
);

/** Monitoring alerts: covenant breaches, overdue submissions. */
export const monitoringAlerts = pgTable(
  "monitoring_alerts",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    kind: text("kind").notNull(), // covenant_breach | submission_overdue
    severity: text("severity").notNull(),
    title: text("title").notNull(),
    detail: jsonb("detail").notNull().default(sql`'{}'::jsonb`),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull().default("open"), // open | closed
    raisedAt: timestamp("raised_at", { withTimezone: true }).notNull().defaultNow(),
    closedBy: uuid("closed_by"),
    closedNote: text("closed_note"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("monitoring_alerts_open_once").on(t.dedupeKey).where(sql`status = 'open'`), index("monitoring_alerts_deal_idx").on(t.dealId)],
);

export const watchlist = pgTable(
  "watchlist",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    reason: text("reason").notNull(),
    addedBy: uuid("added_by"),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    reviewDue: text("review_due").notNull(),
    removedBy: uuid("removed_by"),
    removedNote: text("removed_note"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("watchlist_one_open").on(t.dealId).where(sql`removed_at is null`)],
);

/** Lender reports: a preparer drafts, a different person releases (SOD-6). */
export const lenderReports = pgTable(
  "lender_reports",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    period: text("period").notNull(),
    body: text("body").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status").notNull().default("draft"), // draft | released
    preparedBy: uuid("prepared_by").notNull(),
    preparedAt: timestamp("prepared_at", { withTimezone: true }).notNull().defaultNow(),
    releasedBy: uuid("released_by"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("lender_reports_once").on(t.dealId, t.period), check("lender_reports_releaser", sql`${t.releasedBy} is null or ${t.releasedBy} <> ${t.preparedBy}`)],
);

/** Grievances from borrowers, lenders and partners, with a time limit and escalation. */
export const grievances = pgTable(
  "grievances",
  {
    id: id(),
    ref: text("ref").notNull().unique(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    raisedBy: uuid("raised_by").notNull(),
    dealId: uuid("deal_id"),
    category: text("category").notNull(),
    description: text("description").notNull(),
    status: text("status").notNull().default("open"), // open | in_progress | escalated | resolved
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    escalationLevel: integer("escalation_level").notNull().default(0),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    resolution: text("resolution"),
    resolvedBy: uuid("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("grievances_status_idx").on(t.status, t.dueAt), check("grievances_status", sql`${t.status} in ('open','in_progress','escalated','resolved')`)],
);

/** Sanctions and politically exposed person screening of borrowers and their people. */
export const screenings = pgTable(
  "screenings",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id), // the borrower organisation
    subjectType: text("subject_type").notNull(), // organization | person
    subjectId: uuid("subject_id").notNull(),
    name: text("name").notNull(),
    lists: jsonb("lists").notNull(),
    result: text("result").notNull(), // clear | potential_match
    matches: jsonb("matches").notNull().default(sql`'[]'::jsonb`),
    reviewStatus: text("review_status").notNull().default("not_needed"), // not_needed | pending | cleared | confirmed
    reviewedBy: uuid("reviewed_by"),
    reviewNote: text("review_note"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    screenedBy: uuid("screened_by"),
    screenedAt: timestamp("screened_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("screenings_org_idx").on(t.orgId)],
);

/** A request to waive a covenant breach, decided by the lenders who funded the deal (role review CR-7, LEN-4). */
export const covenantWaivers = pgTable(
  "covenant_waivers",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    alertId: uuid("alert_id").notNull().references(() => monitoringAlerts.id),
    reason: text("reason").notNull(),
    requestedBy: uuid("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    status: text("status").notNull().default("awaiting_lenders"), // awaiting_lenders | approved | refused
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [index("covenant_waivers_deal_idx").on(t.dealId), check("covenant_waivers_status_chk", sql`${t.status} in ('awaiting_lenders','approved','refused')`)],
);

/** Each funded lender's answer to a waiver request. */
export const waiverConsents = pgTable(
  "waiver_consents",
  {
    id: id(),
    waiverId: uuid("waiver_id").notNull().references(() => covenantWaivers.id),
    lenderOrgId: uuid("lender_org_id").notNull().references(() => organizations.id),
    decision: text("decision").notNull().default("pending"), // pending | consent | refuse
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    note: text("note"),
  },
  (t) => [uniqueIndex("waiver_consents_once").on(t.waiverId, t.lenderOrgId), check("waiver_consents_decision_chk", sql`${t.decision} in ('pending','consent','refuse')`)],
);
