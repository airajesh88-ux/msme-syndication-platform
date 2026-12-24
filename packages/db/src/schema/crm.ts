import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, id, paise } from "./columns";
import { organizations } from "./platform";
import { deals } from "./workflow";

/** Referral partners (module 1): CA firms, machinery dealers. One per partner organisation. */
export const referralPartners = pgTable("referral_partners", {
  id: id(),
  orgId: uuid("org_id")
    .notNull()
    .unique()
    .references(() => organizations.id),
  code: text("code").notNull().unique(),
  status: text("status").notNull().default("pending_agreement"), // pending_agreement | active | suspended
  feeBps: integer("fee_bps").notNull(),
  /** Identity check and sanctions screening before any payout (role review CMP-5): pending | verified | failed */
  kycStatus: text("kyc_status").notNull().default("pending"),
  kycCheckedBy: uuid("kyc_checked_by"),
  kycCheckedAt: timestamp("kyc_checked_at", { withTimezone: true }),
  kycNote: text("kyc_note"),
  ...auditColumns(),
});

/** The partner's referral agreement, accepted in the portal with a mock e-sign. */
export const referralAgreements = pgTable(
  "referral_agreements",
  {
    id: id(),
    partnerId: uuid("partner_id")
      .notNull()
      .references(() => referralPartners.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    docVersion: integer("doc_version").notNull(),
    feeBps: integer("fee_bps").notNull(),
    body: text("body").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status").notNull().default("sent"), // sent | accepted | superseded
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by"),
    acceptedName: text("accepted_name"),
    acceptedIp: text("accepted_ip"),
    ...auditColumns(),
  },
  (t) => [uniqueIndex("referral_agreements_version").on(t.partnerId, t.docVersion)],
);

/** Leads (module 1). partner_org_id lets a partner see only the leads it referred (RLS). */
export const leads = pgTable(
  "leads",
  {
    id: id(),
    code: text("code").notNull().unique(),
    companyName: text("company_name").notNull(),
    contactName: text("contact_name").notNull(),
    contactEmail: text("contact_email"),
    /** Encrypted at the application layer (SPEC 7), with a keyed hash for lookups. */
    contactPhoneEnc: text("contact_phone_enc"),
    contactPhoneHash: text("contact_phone_hash"),
    city: text("city"),
    sector: text("sector").notNull(),
    turnoverBand: text("turnover_band").notNull(),
    requestedAmountPaise: paise("requested_amount_paise").notNull(),
    purpose: text("purpose"),
    source: text("source").notNull(), // direct | partner
    partnerId: uuid("partner_id").references(() => referralPartners.id),
    partnerOrgId: uuid("partner_org_id").references(() => organizations.id),
    ownerUserId: uuid("owner_user_id"),
    status: text("status").notNull().default("new"), // new | contacted | qualified | converted | rejected
    qualification: jsonb("qualification"),
    qualifiedAt: timestamp("qualified_at", { withTimezone: true }),
    qualifiedBy: uuid("qualified_by"),
    rejectedReason: text("rejected_reason"),
    /** Why a lead was lost, as a category that can be counted (role review SALES-5). */
    rejectedCategory: text("rejected_category"),
    dealId: uuid("deal_id").references(() => deals.id),
    ...auditColumns(),
  },
  (t) => [
    index("leads_partner_idx").on(t.partnerOrgId),
    index("leads_owner_idx").on(t.ownerUserId),
    check("leads_status_chk", sql`${t.status} in ('new','contacted','qualified','converted','rejected')`),
    check("leads_amount_positive", sql`${t.requestedAmountPaise} > 0`),
  ],
);

/** Calls, meetings, emails and notes. Private notes are seen only by their author (SPEC 5.3). */
export const activities = pgTable(
  "activities",
  {
    id: id(),
    leadId: uuid("lead_id").references(() => leads.id),
    dealId: uuid("deal_id").references(() => deals.id),
    kind: text("kind").notNull(), // call | meeting | email | note
    summary: text("summary").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    isPrivate: boolean("is_private").notNull().default(false),
    ...auditColumns(),
  },
  (t) => [index("activities_lead_idx").on(t.leadId), index("activities_deal_idx").on(t.dealId)],
);

/** Borrower mandate letters (module 8), signed with a mock e-sign until a vendor is chosen. */
export const mandateLetters = pgTable(
  "mandate_letters",
  {
    id: id(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deals.id),
    borrowerOrgId: uuid("borrower_org_id")
      .notNull()
      .references(() => organizations.id),
    docVersion: integer("doc_version").notNull(),
    feeBps: integer("fee_bps").notNull(),
    feePaise: paise("fee_paise").notNull(),
    body: text("body").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status").notNull().default("sent"), // sent | signed | cancelled
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    signedBy: uuid("signed_by"),
    signedName: text("signed_name"),
    signedIp: text("signed_ip"),
    signMethod: text("sign_method"),
    ...auditColumns(),
  },
  (t) => [uniqueIndex("mandate_letters_version").on(t.dealId, t.docVersion), index("mandate_letters_borrower_idx").on(t.borrowerOrgId)],
);
