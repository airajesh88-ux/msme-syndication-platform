import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id } from "./columns";
import { deals } from "./workflow";

/**
 * Credit memo (SPEC 6.3). Each save is a new, immutable version holding its sections (text with
 * {{figure}} references), the figures it was built from, the deviations from credit policy, and the
 * result of the numeric verification. Only a verified version can go to approval.
 */
export const memoVersions = pgTable(
  "memo_versions",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    versionNo: integer("version_no").notNull(),
    sections: jsonb("sections").notNull(), // [{ key, title, text }]
    figures: jsonb("figures").notNull(), // [{ key, label, value, display, source }]
    deviations: jsonb("deviations").notNull(), // [{ key, text, value, limit }]
    figuresSha256: text("figures_sha256").notNull(),
    verified: boolean("verified").notNull(),
    verification: jsonb("verification").notNull(), // { ok, problems: [] , checkedAt }
    preparedBy: uuid("prepared_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("memo_versions_deal_no").on(t.dealId, t.versionNo)],
);

/** Approval decisions on a memo version: approve, send back or decline, with the deviations acknowledged. */
export const memoDecisions = pgTable(
  "memo_decisions",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    memoVersionId: uuid("memo_version_id").notNull().references(() => memoVersions.id),
    decision: text("decision").notNull(), // approve | send_back | decline
    via: text("via").notNull(), // delegated | committee
    deciderId: uuid("decider_id").notNull(),
    note: text("note"),
    acknowledgedDeviations: jsonb("acknowledged_deviations").notNull().default(sql`'[]'::jsonb`),
    revisitOn: text("revisit_on"),
    pdfAttachmentId: uuid("pdf_attachment_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("memo_decisions_deal_idx").on(t.dealId, t.decidedAt), check("memo_decisions_kind", sql`${t.decision} in ('approve','send_back','decline')`)],
);

/** Credit committee meeting for one memo version, with its quorum fixed when it opens. */
export const committeeMeetings = pgTable(
  "committee_meetings",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    memoVersionId: uuid("memo_version_id").notNull().references(() => memoVersions.id),
    status: text("status").notNull().default("open"), // open | decided | cancelled
    quorum: integer("quorum").notNull(),
    approvalsNeeded: integer("approvals_needed").notNull(),
    openedBy: uuid("opened_by").notNull(),
    outcome: text("outcome"), // approve | decline
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("committee_one_open").on(t.dealId).where(sql`status = 'open'`)],
);

export const committeeVotes = pgTable(
  "committee_votes",
  {
    id: id(),
    meetingId: uuid("meeting_id").notNull().references(() => committeeMeetings.id),
    voterId: uuid("voter_id").notNull(),
    vote: text("vote").notNull(), // approve | decline | abstain
    note: text("note"),
    votedAt: timestamp("voted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("committee_votes_once").on(t.meetingId, t.voterId), check("committee_vote_kind", sql`${t.vote} in ('approve','decline','abstain')`)],
);
