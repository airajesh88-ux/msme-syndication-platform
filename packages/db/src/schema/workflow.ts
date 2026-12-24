import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, id, paise } from "./columns";
import { organizations } from "./platform";

/** Deals (module 18). Synthetic only in the PoC. Amounts in integer paise. */
export const deals = pgTable(
  "deals",
  {
    id: id(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    borrowerOrgId: uuid("borrower_org_id")
      .notNull()
      .references(() => organizations.id),
    ownerUserId: uuid("owner_user_id").notNull(),
    amountPaise: paise("amount_paise").notNull(),
    currency: text("currency").notNull().default("INR"),
    loanType: text("loan_type").notNull(),
    /** Proposed tenor in months, set during underwriting (lender gap analysis checks it). */
    tenorMonths: integer("tenor_months"),
    /** Borrower's sector for matching (set during underwriting; lenders' sector limits check it). */
    sector: text("sector"),
    /** After a decline: when the arranger may look at the borrower again. */
    revisitOn: text("revisit_on"),
    /** Credit's sign-off on lender terms that differ from the approved tenor (role review CR-6). */
    termsApprovalHash: text("terms_approval_hash"),
    termsApprovedBy: uuid("terms_approved_by"),
    termsApprovedAt: timestamp("terms_approved_at", { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [index("deals_borrower_idx").on(t.borrowerOrgId), check("deals_amount_positive", sql`${t.amountPaise} > 0`)],
);

/** One workflow instance per deal (SPEC 6.1, 7). */
export const workflowInstances = pgTable(
  "workflow_instances",
  {
    id: id(),
    definition: text("definition").notNull().default("deal"),
    entityType: text("entity_type").notNull().default("deal"),
    entityId: uuid("entity_id").notNull(),
    /** Borrower organisation, so the borrower can see where its own deal stands (RLS). */
    orgId: uuid("org_id").references(() => organizations.id),
    state: text("state").notNull(),
    stateEnteredAt: timestamp("state_entered_at", { withTimezone: true }).notNull().defaultNow(),
    ...auditColumns(),
  },
  (t) => [uniqueIndex("workflow_instances_entity").on(t.entityType, t.entityId), index("workflow_instances_state_idx").on(t.state)],
);

/** Every state change, with the guard result and any override reason (SPEC 6.1). */
export const workflowTransitions = pgTable(
  "workflow_transitions",
  {
    id: id(),
    instanceId: uuid("instance_id")
      .notNull()
      .references(() => workflowInstances.id),
    fromState: text("from_state"),
    toState: text("to_state").notNull(),
    actorUserId: uuid("actor_user_id"),
    reason: text("reason"),
    /** Set when a guard was overridden; the reason is required and counted as a KRI. */
    overrideReason: text("override_reason"),
    guardFailures: jsonb("guard_failures"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("workflow_transitions_instance_idx").on(t.instanceId, t.occurredAt)],
);

/**
 * Tasks for staff, borrowers, lenders and agencies. org_id is the organisation that must do the
 * work (RLS). deal_ref is the deal code, so external users can see which deal without reading it.
 */
export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dealId: uuid("deal_id"),
    dealRef: text("deal_ref"),
    workflowState: text("workflow_state"),
    templateKey: text("template_key"),
    title: text("title").notNull(),
    description: text("description"),
    assigneeRole: text("assignee_role").notNull(),
    assigneeUserId: uuid("assignee_user_id"),
    required: boolean("required").notNull().default(false),
    status: text("status").notNull().default("open"), // open | done | cancelled
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by"),
    completionNote: text("completion_note"),
    /** Screen where the task is done, for example the borrower's mandate letter page. */
    href: text("href"),
    ...auditColumns(),
  },
  (t) => [
    index("tasks_org_status_idx").on(t.orgId, t.status),
    index("tasks_deal_idx").on(t.dealId),
    index("tasks_assignee_idx").on(t.assigneeUserId),
    check("tasks_status_chk", sql`${t.status} in ('open','done','cancelled')`),
  ],
);

/** One SLA timer per task. Breach once: escalate. Breach twice: raise an exception (SPEC 6.1). */
export const slaTimers = pgTable(
  "sla_timers",
  {
    id: id(),
    taskId: uuid("task_id")
      .notNull()
      .unique()
      .references(() => tasks.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("running"), // running | met | breached | cancelled
    breachCount: integer("breach_count").notNull().default(0),
    firstBreachedAt: timestamp("first_breached_at", { withTimezone: true }),
    escalatedToRole: text("escalated_to_role"),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    exceptionId: uuid("exception_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sla_timers_due_idx").on(t.status, t.dueAt)],
);

/** Control register (module 19), seeded from the risk and control matrix. */
export const controls = pgTable("controls", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  objective: text("objective").notNull(),
  ownerRole: text("owner_role").notNull(),
  frequency: text("frequency").notNull(), // continuous | daily | weekly | monthly | quarterly
  kind: text("kind").notNull(), // automated | manual
  status: text("status").notNull().default("active"), // active | planned | retired
  linkedJob: text("linked_job"),
  milestone: text("milestone"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastResult: text("last_result"),
});

export const controlRuns = pgTable(
  "control_runs",
  {
    id: id(),
    controlCode: text("control_code")
      .notNull()
      .references(() => controls.code),
    ranAt: timestamp("ran_at", { withTimezone: true }).notNull().defaultNow(),
    result: text("result").notNull(), // pass | fail
    kind: text("kind").notNull(), // automated | manual
    notes: text("notes"),
    evidenceRef: text("evidence_ref"),
    runBy: uuid("run_by"),
    jobRunId: uuid("job_run_id"),
    exceptionId: uuid("exception_id"),
  },
  (t) => [index("control_runs_control_idx").on(t.controlCode, t.ranAt), check("control_runs_result_chk", sql`${t.result} in ('pass','fail')`)],
);

/** Key risk indicator readings (SPEC 9). */
export const kriValues = pgTable(
  "kri_values",
  {
    id: id(),
    kriKey: text("kri_key").notNull(),
    value: integer("value").notNull(),
    rag: text("rag").notNull(), // green | amber | red
    measuredAt: timestamp("measured_at", { withTimezone: true }).notNull().defaultNow(),
    detail: jsonb("detail"),
  },
  (t) => [index("kri_values_key_idx").on(t.kriKey, t.measuredAt)],
);
