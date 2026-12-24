import { sql } from "drizzle-orm";
import { check, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, id, paise } from "./columns";
import { lenderProfileVersions, lenders } from "./lenders";
import { organizations } from "./platform";
import { deals } from "./workflow";

/** Spread financial statements per deal and fiscal year, on the standard chart of lines (paise). */
export const financialStatements = pgTable(
  "financial_statements",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    fiscalYear: text("fiscal_year").notNull(), // FY2025
    lines: jsonb("lines").notNull(), // { revenue: "123", ... } in paise
    source: text("source").notNull(), // manual | mapped
    ...auditColumns(),
  },
  (t) => [uniqueIndex("financial_statements_deal_year").on(t.dealId, t.fiscalYear)],
);

/** How a borrower's own line labels map to the standard chart, kept for the next upload. */
export const spreadMappings = pgTable(
  "spread_mappings",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    sourceLabel: text("source_label").notNull(),
    standardKey: text("standard_key").notNull(), // a standard line, or "ignore"
    ...auditColumns(),
  },
  (t) => [uniqueIndex("spread_mappings_org_label").on(t.orgId, t.sourceLabel)],
);

/** Seven-pillar assessment (configurable checklist), one row per pillar per deal. */
export const pillarAssessments = pgTable(
  "pillar_assessments",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    pillarKey: text("pillar_key").notNull(),
    answers: jsonb("answers").notNull(), // { questionKey: { answer: yes|no|na, note } }
    rating: integer("rating").notNull(),
    note: text("note"),
    ...auditColumns(),
  },
  (t) => [uniqueIndex("pillar_assessments_deal_pillar").on(t.dealId, t.pillarKey), check("pillar_rating_chk", sql`${t.rating} between 1 and 5`)],
);

/** A scorecard result, locked to the configuration version that produced it. */
export const scores = pgTable(
  "scores",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    role: text("role").notNull(), // champion | challenger
    scorecardKey: text("scorecard_key").notNull(),
    configVersionId: uuid("config_version_id"),
    configVersionNo: integer("config_version_no"),
    inputs: jsonb("inputs").notNull(),
    breakdown: jsonb("breakdown").notNull(),
    total: doublePrecision("total").notNull(),
    grade: text("grade").notNull(),
    computedBy: uuid("computed_by"),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("scores_deal_idx").on(t.dealId, t.computedAt)],
);

/** Fraud and red-flag checks; a person clears each with a note. */
export const fraudFlags = pgTable(
  "fraud_flags",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    code: text("code").notNull(),
    severity: text("severity").notNull(), // low | medium | high
    title: text("title").notNull(),
    detail: jsonb("detail"),
    status: text("status").notNull().default("open"), // open | cleared
    clearedBy: uuid("cleared_by"),
    clearNote: text("clear_note"),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    raisedAt: timestamp("raised_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("fraud_flags_open_once").on(t.dealId, t.code).where(sql`status = 'open'`)],
);

/** Collateral register: asset, title, encumbrance, value and insurance. */
export const collaterals = pgTable(
  "collaterals",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    securityType: text("security_type").notNull(), // keys of SECURITY_TYPES
    description: text("description").notNull(),
    ownerName: text("owner_name").notNull(),
    location: text("location"),
    marketValuePaise: paise("market_value_paise").notNull(),
    valuedOn: text("valued_on"),
    valuationSource: text("valuation_source").notNull().default("declared"), // declared | agency
    titleStatus: text("title_status").notNull().default("not_checked"), // not_checked | clear | issues
    encumbrance: text("encumbrance"),
    insurer: text("insurer"),
    sumInsuredPaise: paise("sum_insured_paise"),
    insuranceExpiry: text("insurance_expiry"),
    ...auditColumns(),
  },
  (t) => [index("collaterals_deal_idx").on(t.dealId), check("collaterals_value_chk", sql`${t.marketValuePaise} >= 0`)],
);

/** Files that are not checklist documents: agency reports and field visit photos. Write-once, scanned. */
export const attachments = pgTable(
  "attachments",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id), // the uploader's organisation
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    kind: text("kind").notNull(), // agency_report | visit_photo
    storageKey: text("storage_key").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    scanStatus: text("scan_status").notNull(),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    takenAt: timestamp("taken_at", { withTimezone: true }),
    uploadedBy: uuid("uploaded_by").notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("attachments_deal_idx").on(t.dealId)],
);

/** Field visit report with location and time captured on the device. */
export const fieldVisits = pgTable(
  "field_visits",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    visitedOn: text("visited_on").notNull(),
    visitorId: uuid("visitor_id").notNull(),
    observations: text("observations").notNull(),
    checklist: jsonb("checklist").notNull(),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    photoIds: jsonb("photo_ids").notNull().default(sql`'[]'::jsonb`),
    ...auditColumns(),
  },
  (t) => [index("field_visits_deal_idx").on(t.dealId)],
);

/** Work given to an outside agency (valuer, lawyer, technical expert), and its report. */
export const agencyAssignments = pgTable(
  "agency_assignments",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    agencyOrgId: uuid("agency_org_id").notNull().references(() => organizations.id),
    kind: text("kind").notNull(), // valuation | legal_title | technical | stock_audit
    collateralId: uuid("collateral_id").references(() => collaterals.id),
    instructions: text("instructions").notNull(),
    status: text("status").notNull().default("assigned"), // assigned | submitted | accepted | returned
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    reportAttachmentId: uuid("report_attachment_id").references(() => attachments.id),
    findings: jsonb("findings"),
    submittedBy: uuid("submitted_by"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    decidedBy: uuid("decided_by"),
    decisionNote: text("decision_note"),
    ...auditColumns(),
  },
  (t) => [index("agency_assignments_agency_idx").on(t.agencyOrgId, t.status), index("agency_assignments_deal_idx").on(t.dealId)],
);

/** Gap analysis of the diligence pack against each lender's active profile. */
export const lenderGaps = pgTable(
  "lender_gaps",
  {
    id: id(),
    dealId: uuid("deal_id").notNull().references(() => deals.id),
    lenderId: uuid("lender_id").notNull().references(() => lenders.id),
    profileVersionId: uuid("profile_version_id").notNull().references(() => lenderProfileVersions.id),
    result: text("result").notNull(), // eligible | soft_gaps | hard_fail
    hardFails: jsonb("hard_fails").notNull(),
    softGaps: jsonb("soft_gaps").notNull(),
    securityCover: doublePrecision("security_cover"),
    ranBy: uuid("ran_by"),
    ranAt: timestamp("ran_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("lender_gaps_deal_idx").on(t.dealId, t.ranAt)],
);
