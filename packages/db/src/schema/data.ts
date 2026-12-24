import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id } from "./columns";
import { dataPulls, documentVersions } from "./onboarding";
import { organizations } from "./platform";
import { deals } from "./workflow";

/**
 * Every figure the platform holds about a borrower, with where it came from (SPEC 8, M7):
 * the outside pull, the uploaded document version, or the person who keyed it in.
 * A newer figure for the same field and source supersedes the older one; nothing is deleted.
 */
export const dataPoints = pgTable(
  "data_points",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dealId: uuid("deal_id").references(() => deals.id),
    field: text("field").notNull(), // gst.monthly_turnover | bank.monthly_credits | mca.filings | litigation.cases | audited.revenue | ...
    value: jsonb("value").notNull(),
    source: text("source").notNull(), // gst | mca | litigation | account_aggregator | bank_statement_upload | manual
    adapter: text("adapter"),
    dataPullId: uuid("data_pull_id").references(() => dataPulls.id),
    documentVersionId: uuid("document_version_id").references(() => documentVersions.id),
    enteredBy: uuid("entered_by"),
    note: text("note"),
    asOf: text("as_of"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
  },
  (t) => [index("data_points_deal_idx").on(t.dealId, t.field), index("data_points_org_idx").on(t.orgId, t.field)],
);

/** Circuit breaker per outside source: after repeated failures calls stop for a while and fall back to people. */
export const adapterHealth = pgTable("adapter_health", {
  adapter: text("adapter").primaryKey(),
  state: text("state").notNull().default("closed"), // closed | open
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  openedUntil: timestamp("opened_until", { withTimezone: true }),
  lastError: text("last_error"),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Results of comparing one source with another for a deal; a mismatch raises an exception. */
export const crossChecks = pgTable(
  "cross_checks",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deals.id),
    checkKey: text("check_key").notNull(), // gst_vs_bank | aa_vs_upload | audited_vs_mca
    status: text("status").notNull(), // pass | mismatch | not_enough_data
    detail: jsonb("detail").notNull(),
    exceptionId: uuid("exception_id"),
    ranBy: uuid("ran_by"),
    ranAt: timestamp("ran_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("cross_checks_deal_idx").on(t.dealId, t.checkKey, t.ranAt)],
);

