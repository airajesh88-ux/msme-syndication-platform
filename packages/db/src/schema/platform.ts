import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { auditColumns, id, paise } from "./columns";
import { authUser } from "./auth";

export const ORG_TYPES = ["platform", "borrower", "lender", "partner", "agency"] as const;
export type OrgType = (typeof ORG_TYPES)[number];

/** A promoter group: borrowers under common control, whose exposure is added up (role review CR-1). */
export const borrowerGroups = pgTable("borrower_groups", {
  id: id(),
  name: text("name").notNull().unique(),
  ...auditColumns(),
});

export const organizations = pgTable(
  "organizations",
  {
    id: id(),
    type: text("type").$type<OrgType>().notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("active"), // active | suspended
    isSynthetic: boolean("is_synthetic").notNull().default(true),
    /** Borrowers only: the promoter group it belongs to, if any. */
    groupId: uuid("group_id").references((): AnyPgColumn => borrowerGroups.id),
    ...auditColumns(),
  },
  (t) => [check("organizations_type_chk", sql`${t.type} in ('platform','borrower','lender','partner','agency')`)],
);

export const roles = pgTable("roles", {
  key: text("key").primaryKey(),
  orgType: text("org_type").$type<OrgType>().notNull(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  /** Assigning a privileged role needs a checker (SPEC 5.6). */
  privileged: boolean("privileged").notNull().default(false),
});

export const permissions = pgTable("permissions", {
  key: text("key").primaryKey(),
  description: text("description").notNull(),
  /** Needs fresh MFA within 10 minutes (SPEC 5.2). */
  stepUp: boolean("step_up").notNull().default(false),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleKey: text("role_key")
      .notNull()
      .references(() => roles.key),
    permissionKey: text("permission_key")
      .notNull()
      .references(() => permissions.key),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    changeRequestId: uuid("change_request_id"),
  },
  (t) => [primaryKey({ columns: [t.roleKey, t.permissionKey] })],
);

/** A user's role in an organisation. Tenant-scoped (RLS). */
export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUser.id),
    roleKey: text("role_key")
      .notNull()
      .references(() => roles.key),
    status: text("status").notNull().default("active"), // active | revoked
    /** Delegation-of-authority limit in paise for credit approvals (null = none). */
    approvalLimitPaise: paise("approval_limit_paise"),
    changeRequestId: uuid("change_request_id"),
    /** Time-limited access (for example an inspector): the membership stops counting after this moment. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** The person's named manager in this organisation; a missed deadline is escalated to them too (role review COO-2). */
    managerUserId: uuid("manager_user_id"),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex("memberships_unique_active")
      .on(t.orgId, t.userId, t.roleKey)
      .where(sql`${t.status} = 'active'`),
    index("memberships_user_idx").on(t.userId),
  ],
);

/** Single-use invitations, 72 hours (SPEC 5.2). Token stored as a hash only. */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    email: text("email").notNull(),
    name: text("name").notNull(),
    roleKey: text("role_key")
      .notNull()
      .references(() => roles.key),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    changeRequestId: uuid("change_request_id"),
    ...auditColumns(),
  },
  (t) => [index("invitations_org_idx").on(t.orgId), index("invitations_email_idx").on(t.email)],
);

/**
 * Append-only, hash-chained audit log (SPEC 7). The app role has INSERT and SELECT only.
 * hash = sha256(prev_hash || canonical_json(event)).
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    id: uuid("id").notNull().unique(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    actorUserId: uuid("actor_user_id"),
    actorOrgId: uuid("actor_org_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    requestId: text("request_id"),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [
    index("audit_events_actor_idx").on(t.actorUserId),
    index("audit_events_entity_idx").on(t.entityType, t.entityId),
    index("audit_events_action_idx").on(t.action),
    index("audit_events_time_idx").on(t.occurredAt),
  ],
);

/** Reads of sensitive records (SPEC 5.1, 7). */
export const dataAccessEvents = pgTable(
  "data_access_events",
  {
    id: id(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    actorUserId: uuid("actor_user_id").notNull(),
    actorOrgId: uuid("actor_org_id"),
    targetOrgId: uuid("target_org_id"),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    purpose: text("purpose"),
    requestId: text("request_id"),
  },
  (t) => [index("data_access_actor_idx").on(t.actorUserId), index("data_access_target_idx").on(t.targetOrgId)],
);

export const CHANGE_REQUEST_STATUSES = ["pending", "approved", "rejected", "cancelled", "failed"] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

/** Generic maker and checker (SPEC 9). */
export const changeRequests = pgTable(
  "change_requests",
  {
    id: id(),
    orgId: uuid("org_id").references(() => organizations.id),
    type: text("type").notNull(),
    summary: text("summary").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").$type<ChangeRequestStatus>().notNull().default("pending"),
    makerId: uuid("maker_id").notNull(),
    makerReason: text("maker_reason").notNull(),
    checkerId: uuid("checker_id"),
    checkerComment: text("checker_comment"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    result: jsonb("result"),
    ...auditColumns(),
  },
  (t) => [
    index("change_requests_status_idx").on(t.status),
    check("change_requests_checker_not_maker", sql`${t.checkerId} is null or ${t.checkerId} <> ${t.makerId}`),
  ],
);

/** Versioned configuration (SPEC 2.6, 5.6). */
export const configItems = pgTable("config_items", {
  key: text("key").primaryKey(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  /** Name of the Zod schema in packages/core/config/schemas.ts that validates values. */
  schemaName: text("schema_name").notNull(),
});

export const configVersions = pgTable(
  "config_versions",
  {
    id: id(),
    key: text("key")
      .notNull()
      .references(() => configItems.key),
    version: integer("version").notNull(),
    value: jsonb("value").notNull(),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("pending"), // pending | approved | rejected
    changeRequestId: uuid("change_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by"),
    approvedBy: uuid("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("config_versions_key_version").on(t.key, t.version)],
);

export const featureFlags = pgTable(
  "feature_flags",
  {
    id: id(),
    key: text("key").notNull(),
    environment: text("environment").notNull(),
    orgId: uuid("org_id").references(() => organizations.id),
    enabled: boolean("enabled").notNull(),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex("feature_flags_scope").on(t.key, t.environment, sql`coalesce(${t.orgId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
  ],
);

export const ipAllowlist = pgTable("ip_allowlist", {
  id: id(),
  cidr: text("cidr").notNull(),
  note: text("note").notNull(),
  ...auditColumns(),
});

export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    job: text("job").notNull(),
    status: text("status").notNull(), // running | succeeded | failed
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    detail: jsonb("detail"),
    error: text("error"),
    retryOf: uuid("retry_of"),
    triggeredBy: uuid("triggered_by"),
  },
  (t) => [index("job_runs_job_idx").on(t.job, t.startedAt)],
);

/** Controls hub exceptions (SPEC 9): ageing, owner, escalation, no self-clear. */
export const exceptions = pgTable(
  "exceptions",
  {
    id: id(),
    code: text("code").notNull(),
    severity: text("severity").notNull(), // low | medium | high | critical
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    detail: jsonb("detail"),
    status: text("status").notNull().default("open"),
    raisedBy: uuid("raised_by"),
    raisedAt: timestamp("raised_at", { withTimezone: true }).notNull().defaultNow(),
    clearedBy: uuid("cleared_by"),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    // Controls hub (M3)
    title: text("title"),
    controlCode: text("control_code"),
    ownerRole: text("owner_role"),
    assignedTo: uuid("assigned_to"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    escalationLevel: integer("escalation_level").notNull().default(0),
    lastEscalatedAt: timestamp("last_escalated_at", { withTimezone: true }),
    clearNote: text("clear_note"),
    /** One open exception per cause: the same check failing again does not pile up duplicates. */
    dedupeKey: text("dedupe_key"),
  },
  (t) => [
    index("exceptions_status_idx").on(t.status),
    uniqueIndex("exceptions_open_dedupe").on(t.dedupeKey).where(sql`${t.status} = 'open' and ${t.dedupeKey} is not null`),
    check("exceptions_no_self_clear", sql`${t.clearedBy} is null or ${t.raisedBy} is null or ${t.clearedBy} <> ${t.raisedBy}`),
  ],
);

/** Synthetic mail and SMS sink used instead of real providers until vendors are chosen. */
export const devOutbox = pgTable(
  "dev_outbox",
  {
    id: id(),
    channel: text("channel").notNull(), // email | sms
    recipient: text("recipient").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("dev_outbox_recipient_idx").on(t.recipient, t.createdAt)],
);

/** Read-only "view as" for support (SPEC 5.2). No impersonation. */
export const viewAsGrants = pgTable("view_as_grants", {
  id: id(),
  supportUserId: uuid("support_user_id").notNull(),
  targetUserId: uuid("target_user_id").notNull(),
  reason: text("reason").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const breakGlassEvents = pgTable("break_glass_events", {
  id: id(),
  userId: uuid("user_id").notNull(),
  reason: text("reason").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  reviewedBy: uuid("reviewed_by"),
  reviewNote: text("review_note"),
  stepUpVerified: integer("step_up_verified").notNull().default(0),
});

/** A legal hold stops scheduled deletion of a deal's or a borrower's records (role review LEG-4). */
export const legalHolds = pgTable(
  "legal_holds",
  {
    id: id(),
    entityType: text("entity_type").notNull(), // deal | borrower | lead
    entityId: uuid("entity_id").notNull(),
    reason: text("reason").notNull(),
    placedBy: uuid("placed_by").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
    releasedBy: uuid("released_by"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseNote: text("release_note"),
  },
  (t) => [index("legal_holds_entity_idx").on(t.entityType, t.entityId), check("legal_holds_type_chk", sql`${t.entityType} in ('deal','borrower','lead')`)],
);

/** Data-rights requests from the people whose data the platform holds (role review CMP-2, BOR-4). */
export const dataRequests = pgTable(
  "data_requests",
  {
    id: id(),
    ref: text("ref").notNull().unique(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    raisedBy: uuid("raised_by").notNull(),
    kind: text("kind").notNull(), // access | correction | erasure | nomination
    details: text("details").notNull(),
    status: text("status").notNull().default("open"), // open | in_progress | completed | refused
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    response: text("response"),
    handledBy: uuid("handled_by"),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("data_requests_org_idx").on(t.orgId),
    check("data_requests_kind_chk", sql`${t.kind} in ('access','correction','erasure','nomination')`),
    check("data_requests_status_chk", sql`${t.status} in ('open','in_progress','completed','refused')`),
  ],
);

/** The arranger's register of vendors and data processors and their due diligence (role review REG-6). */
export const vendors = pgTable(
  "vendors",
  {
    id: id(),
    name: text("name").notNull().unique(),
    service: text("service").notNull(),
    dataHeld: text("data_held").notNull(),
    dataLocation: text("data_location").notNull(),
    criticality: text("criticality").notNull().default("medium"), // high | medium | low
    status: text("status").notNull().default("in_use"), // in_use | planned | retired
    dueDiligence: text("due_diligence").notNull().default("not_started"), // not_started | in_progress | done
    contractSigned: boolean("contract_signed").notNull().default(false),
    dpaSigned: boolean("dpa_signed").notNull().default(false),
    lastReviewedOn: text("last_reviewed_on"),
    nextReviewOn: text("next_review_on"),
    notes: text("notes"),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("vendors_criticality_chk", sql`${t.criticality} in ('high','medium','low')`),
    check("vendors_status_chk", sql`${t.status} in ('in_use','planned','retired')`),
    check("vendors_dd_chk", sql`${t.dueDiligence} in ('not_started','in_progress','done')`),
  ],
);

export const SIGNUP_PROFILE_TYPES = ["borrower", "lender", "partner"] as const;
export type SignupProfileType = (typeof SIGNUP_PROFILE_TYPES)[number];

/**
 * Self sign-up: a person creates an account and a profile for their organisation. Nothing is
 * created in the business tables, and they see no deals, until platform staff approve it.
 */
export const signupApplications = pgTable(
  "signup_applications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUser.id),
    profileType: text("profile_type").$type<SignupProfileType>().notNull(),
    email: text("email").notNull(),
    contactName: text("contact_name").notNull(),
    orgName: text("org_name"),
    /** Profile answers that differ by type (city, sector, lender type and so on). No PAN or account numbers. */
    details: jsonb("details").notNull().default({}),
    status: text("status").notNull().default("draft"), // draft | submitted | approval_pending | approved | rejected | withdrawn
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    reviewerId: uuid("reviewer_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionReason: text("decision_reason"),
    changeRequestId: uuid("change_request_id"),
    orgId: uuid("org_id").references(() => organizations.id),
    ...auditColumns(),
  },
  (t) => [
    index("signup_applications_user_idx").on(t.userId),
    index("signup_applications_status_idx").on(t.status),
    uniqueIndex("signup_applications_one_open")
      .on(t.userId)
      .where(sql`${t.status} in ('draft','submitted','approval_pending')`),
    check("signup_applications_type_chk", sql`${t.profileType} in ('borrower','lender','partner')`),
    check("signup_applications_status_chk", sql`${t.status} in ('draft','submitted','approval_pending','approved','rejected','withdrawn')`),
  ],
);

/** Sliding-window counters for the public sign-up page (keys are hashes, never raw emails or IPs). */
export const signupThrottle = pgTable(
  "signup_throttle",
  {
    id: id(),
    keyHash: text("key_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("signup_throttle_key_idx").on(t.keyHash, t.createdAt)],
);
