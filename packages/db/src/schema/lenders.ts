import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, id, paise } from "./columns";
import { organizations } from "./platform";
import { deals } from "./workflow";

/**
 * Lenders (module 3): one per lender organisation. A lender sees no deal until its entity
 * check is done and an authorised signatory has signed the fee and non-circumvention agreement.
 */
export const lenders = pgTable(
  "lenders",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .unique()
      .references(() => organizations.id),
    code: text("code").notNull().unique(),
    lenderType: text("lender_type").notNull(), // bank | nbfc | aif | family_office | other
    status: text("status").notNull().default("pending_kyc"), // pending_kyc | pending_agreement | active | suspended
    legalName: text("legal_name"),
    regulatorRef: text("regulator_ref"),
    panEnc: text("pan_enc"),
    panHash: text("pan_hash"),
    panLast4: text("pan_last4"),
    registeredAddress: text("registered_address"),
    kybStatus: text("kyb_status").notNull().default("not_started"), // not_started | verified | manual_review | failed
    kybCheckedAt: timestamp("kyb_checked_at", { withTimezone: true }),
    feeBps: integer("fee_bps").notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    suspendedReason: text("suspended_reason"),
    ...auditColumns(),
  },
  (t) => [
    check("lenders_status_chk", sql`${t.status} in ('pending_kyc','pending_agreement','active','suspended')`),
    check("lenders_type_chk", sql`${t.lenderType} in ('bank','nbfc','aif','family_office','other')`),
  ],
);

/** People who may sign for the lender, each with their own identity check. */
export const lenderSignatories = pgTable(
  "lender_signatories",
  {
    id: id(),
    lenderId: uuid("lender_id")
      .notNull()
      .references(() => lenders.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    fullName: text("full_name").notNull(),
    designation: text("designation").notNull(),
    email: text("email").notNull(),
    panEnc: text("pan_enc"),
    panHash: text("pan_hash"),
    panLast4: text("pan_last4"),
    authorityRef: text("authority_ref"),
    kycStatus: text("kyc_status").notNull().default("not_started"),
    kycCheckedAt: timestamp("kyc_checked_at", { withTimezone: true }),
    status: text("status").notNull().default("active"), // active | removed
    ...auditColumns(),
  },
  (t) => [index("lender_signatories_lender_idx").on(t.lenderId), uniqueIndex("lender_signatories_email").on(t.lenderId, t.email).where(sql`status = 'active'`)],
);

/** The lender's fee and non-circumvention agreement, signed in the portal (mock e-sign). */
export const lenderAgreements = pgTable(
  "lender_agreements",
  {
    id: id(),
    lenderId: uuid("lender_id")
      .notNull()
      .references(() => lenders.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    docVersion: integer("doc_version").notNull(),
    feeBps: integer("fee_bps").notNull(),
    nonCircumventionMonths: integer("non_circumvention_months").notNull(),
    body: text("body").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status").notNull().default("sent"), // sent | signed | superseded
    signedAt: timestamp("signed_at", { withTimezone: true }),
    signedBy: uuid("signed_by"),
    signatoryId: uuid("signatory_id").references(() => lenderSignatories.id),
    signedName: text("signed_name"),
    signedIp: text("signed_ip"),
    ...auditColumns(),
  },
  (t) => [uniqueIndex("lender_agreements_version").on(t.lenderId, t.docVersion)],
);

/**
 * Requirement profiles, one row per version. The lender's admin proposes a version; it
 * becomes active only when a platform checker approves it. Versions are never edited.
 */
export const lenderProfileVersions = pgTable(
  "lender_profile_versions",
  {
    id: id(),
    lenderId: uuid("lender_id")
      .notNull()
      .references(() => lenders.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    versionNo: integer("version_no").notNull(),
    status: text("status").notNull().default("pending"), // pending | active | superseded | rejected | withdrawn
    profile: jsonb("profile").notNull(),
    changeNote: text("change_note").notNull(),
    changeRequestId: uuid("change_request_id"),
    proposedBy: uuid("proposed_by").notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex("lender_profile_versions_no").on(t.lenderId, t.versionNo),
    uniqueIndex("lender_profile_one_active").on(t.lenderId).where(sql`status = 'active'`),
    uniqueIndex("lender_profile_one_pending").on(t.lenderId).where(sql`status = 'pending'`),
    check("lender_profile_status_chk", sql`${t.status} in ('pending','active','superseded','rejected','withdrawn')`),
  ],
);

/**
 * A lender's access to one deal (filled in from M10, after the NDA). The database refuses a
 * lender's read of a deal unless a live grant exists and the lender is active (signed agreement).
 */
export const dealRoomGrants = pgTable(
  "deal_room_grants",
  {
    id: id(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deals.id),
    lenderOrgId: uuid("lender_org_id")
      .notNull()
      .references(() => organizations.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    grantedBy: uuid("granted_by"),
    amountCapPaise: paise("amount_cap_paise"),
    ...auditColumns(),
  },
  (t) => [index("deal_room_grants_lender_idx").on(t.lenderOrgId), index("deal_room_grants_deal_idx").on(t.dealId)],
);
