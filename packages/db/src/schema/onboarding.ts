import { sql } from "drizzle-orm";
import { boolean, check, customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, id } from "./columns";
import { organizations } from "./platform";
import { deals } from "./workflow";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** Company record for a borrower organisation (module 2). PAN encrypted with a keyed hash for lookups. */
export const borrowerProfiles = pgTable("borrower_profiles", {
  id: id(),
  orgId: uuid("org_id")
    .notNull()
    .unique()
    .references(() => organizations.id),
  legalName: text("legal_name").notNull(),
  constitution: text("constitution").notNull(),
  panEnc: text("pan_enc"),
  panHash: text("pan_hash"),
  panLast4: text("pan_last4"),
  gstin: text("gstin"),
  cin: text("cin"),
  incorporatedOn: text("incorporated_on"),
  registeredAddress: text("registered_address"),
  kybStatus: text("kyb_status").notNull().default("not_started"), // not_started | verified | manual_review | failed
  kybCheckedAt: timestamp("kyb_checked_at", { withTimezone: true }),
  ...auditColumns(),
});

/** Promoters, directors and guarantors of a borrower. */
export const persons = pgTable(
  "persons",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    fullName: text("full_name").notNull(),
    email: text("email"),
    isPromoter: boolean("is_promoter").notNull().default(false),
    isDirector: boolean("is_director").notNull().default(false),
    isGuarantor: boolean("is_guarantor").notNull().default(false),
    panEnc: text("pan_enc"),
    panHash: text("pan_hash"),
    panLast4: text("pan_last4"),
    kycStatus: text("kyc_status").notNull().default("not_started"),
    kycCheckedAt: timestamp("kyc_checked_at", { withTimezone: true }),
    invitationId: uuid("invitation_id"),
    ...auditColumns(),
  },
  (t) => [index("persons_org_idx").on(t.orgId), index("persons_email_idx").on(t.email)],
);

/** Consents (module 5): purpose, scope, expiry, withdrawal. A data pull must point to an active one. */
export const consents = pgTable(
  "consents",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    /** Set for a person's own consent (for example a guarantor's bureau check); null for the company's. */
    subjectPersonId: uuid("subject_person_id").references(() => persons.id),
    purpose: text("purpose").notNull(),
    text: text("text").notNull(),
    textSha256: text("text_sha256").notNull(),
    status: text("status").notNull().default("active"), // active | withdrawn | expired
    givenBy: uuid("given_by").notNull(),
    givenAt: timestamp("given_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    withdrawnBy: uuid("withdrawn_by"),
    givenIp: text("given_ip"),
  },
  (t) => [
    index("consents_org_purpose_idx").on(t.orgId, t.purpose, t.status),
    check("consents_status_chk", sql`${t.status} in ('active','withdrawn','expired')`),
    check("consents_expiry_after_given", sql`${t.expiresAt} > ${t.givenAt}`),
  ],
);

export const consentEvents = pgTable(
  "consent_events",
  {
    id: id(),
    consentId: uuid("consent_id")
      .notNull()
      .references(() => consents.id),
    orgId: uuid("org_id").notNull(),
    event: text("event").notNull(), // given | withdrawn | expired | used
    actorUserId: uuid("actor_user_id"),
    dataPullId: uuid("data_pull_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("consent_events_consent_idx").on(t.consentId)],
);

/** Every pull of outside data. consent_id is required, and a database trigger re-checks it. */
export const dataPulls = pgTable(
  "data_pulls",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dealId: uuid("deal_id").references(() => deals.id),
    kind: text("kind").notNull(), // kyc_company | kyc_person | gst | bureau
    purpose: text("purpose").notNull(),
    subjectPersonId: uuid("subject_person_id").references(() => persons.id),
    consentId: uuid("consent_id")
      .notNull()
      .references(() => consents.id),
    adapter: text("adapter").notNull(),
    status: text("status").notNull(), // succeeded | failed
    result: jsonb("result"),
    attempts: integer("attempts").notNull().default(1),
    error: text("error"),
    requestedBy: uuid("requested_by"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("data_pulls_org_idx").on(t.orgId, t.occurredAt)],
);

/** One row per outside call (SPEC 8), without sensitive payloads. */
export const integrationCalls = pgTable(
  "integration_calls",
  {
    id: id(),
    adapter: text("adapter").notNull(),
    operation: text("operation").notNull(),
    status: text("status").notNull(),
    latencyMs: integer("latency_ms").notNull(),
    consentId: uuid("consent_id"),
    requestId: text("request_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("integration_calls_time_idx").on(t.occurredAt)],
);

/** Documents (document service). One document per checklist item per deal; files live in versions. */
export const documents = pgTable(
  "documents",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dealId: uuid("deal_id").references(() => deals.id),
    requirementKey: text("requirement_key"),
    category: text("category").notNull(),
    classifiedBy: text("classified_by").notNull(), // checklist | filename_rule | person
    title: text("title").notNull(),
    currentVersion: integer("current_version").notNull().default(0),
    reviewStatus: text("review_status").notNull().default("pending"), // pending | accepted | rejected
    reviewNote: text("review_note"),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    index("documents_deal_idx").on(t.dealId),
    uniqueIndex("documents_deal_requirement").on(t.dealId, t.requirementKey).where(sql`${t.requirementKey} is not null`),
  ],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: id(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    docVersion: integer("doc_version").notNull(),
    storageKey: text("storage_key").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    scanStatus: text("scan_status").notNull().default("pending"), // pending | clean | infected | failed
    scanSignature: text("scan_signature"),
    scannedAt: timestamp("scanned_at", { withTimezone: true }),
    tamperFlags: jsonb("tamper_flags"),
    uploadedBy: uuid("uploaded_by").notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("document_versions_doc_version").on(t.documentId, t.docVersion), index("document_versions_scan_idx").on(t.scanStatus)],
);

/** File bytes for the PoC's database storage adapter (Vercel Blob or S3 replace it by configuration). */
export const fileBlobs = pgTable(
  "file_blobs",
  {
    key: text("key").primaryKey(),
    /** The bytes themselves while files live in Postgres; empty when they live in object storage. */
    bytes: bytea("bytes"),
    /** Where the bytes are: postgres (this row) or vercel-blob (a private Blob store, role review TECH-4). */
    backend: text("backend").notNull().default("postgres"),
    sizeBytes: integer("size_bytes"),
    contentType: text("content_type").notNull(),
    sha256: text("sha256").notNull(),
    writeOnce: boolean("write_once").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("file_blobs_backend", sql`(${t.backend} = 'postgres' and ${t.bytes} is not null) or (${t.backend} = 'vercel-blob' and ${t.bytes} is null)`)],
);

/** When borrowers were last reminded about missing documents for a deal. */
export const documentReminders = pgTable("document_reminders", {
  dealId: uuid("deal_id")
    .primaryKey()
    .references(() => deals.id),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull(),
  missing: integer("missing").notNull(),
});
