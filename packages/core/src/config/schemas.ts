import { z } from "zod";
import { ALL_ROLES } from "@msme/authz";
import { DEAL_STATES } from "../workflow/definition";

/** Validation for each configuration item (SPEC 2.6). Money in integer paise as strings. */
const paise = z.string().regex(/^\d+$/, "Amount in paise, digits only");

export const CONFIG_SCHEMAS = {
  doa_limits: z
    .object({
      credit_officer: paise,
      credit_head: paise,
      committee_above: paise,
    })
    .strict(),
  workflow_sla_hours: z.record(z.string(), z.number().int().positive().max(24 * 90)),
  fee_schedule: z
    .object({
      arrangement_fee_bps: z.number().int().min(0).max(1000),
      gst_rate_bps: z.number().int().min(0).max(5000),
      minimum_fee_paise: paise,
    })
    .strict(),
  task_templates: z.partialRecord(
    z.enum(DEAL_STATES),
    z.array(
      z
        .object({
          key: z.string().regex(/^[a-z0-9_]+$/, "Lower case letters, digits and underscores"),
          title: z.string().min(3).max(200),
          role: z.enum(ALL_ROLES as [string, ...string[]]),
          party: z.enum(["platform", "borrower"]),
          required: z.boolean(),
          slaHours: z.number().int().positive().max(24 * 90).optional(),
        })
        .strict(),
    ).max(20),
  ),
  sla_escalation: z
    .object({
      after_breach_hours: z.number().int().positive().max(24 * 30),
      escalate_to: z.partialRecord(z.enum(ALL_ROLES as [string, ...string[]]), z.enum(ALL_ROLES as [string, ...string[]])),
      default_escalation_role: z.enum(ALL_ROLES as [string, ...string[]]),
    })
    .strict(),
  kri_thresholds: z.record(
    z.string(),
    z.object({ amber: z.number().int().min(0), red: z.number().int().min(0) }).strict().refine((t) => t.red >= t.amber, "red must be at least amber"),
  ),
  qualification_checklist: z
    .object({
      min_amount_paise: paise,
      max_amount_paise: paise,
      sectors: z.array(z.string().min(2)).min(1),
      items: z
        .array(z.object({ key: z.string().regex(/^[a-z0-9_]+$/), question: z.string().min(5).max(300), required: z.boolean() }).strict())
        .min(1)
        .max(30),
    })
    .strict(),
  mandate_terms: z
    .object({
      exclusivity_days: z.number().int().min(0).max(365),
      validity_days: z.number().int().min(30).max(730),
      default_referral_fee_bps: z.number().int().min(0).max(500),
    })
    .strict(),
  session_policy: z
    .object({
      staff_idle_minutes: z.number().int().min(5).max(60),
      external_idle_minutes: z.number().int().min(5).max(120),
      lockout_attempts: z.number().int().min(3).max(10),
      lockout_minutes: z.number().int().min(5).max(120),
    })
    .strict(),
} as const;

export type ConfigSchemaName = keyof typeof CONFIG_SCHEMAS;

export const CONFIG_ITEMS: { key: string; description: string; category: string; schemaName: ConfigSchemaName; initial: unknown }[] = [
  {
    key: "credit.doa_limits",
    description: "Delegation-of-authority limits for credit approval (paise)",
    category: "Credit policy",
    schemaName: "doa_limits",
    initial: { credit_officer: "1000000000", credit_head: "5000000000", committee_above: "5000000000" },
  },
  {
    key: "workflow.sla_hours",
    description: "Target hours per deal stage before escalation",
    category: "Workflow",
    schemaName: "workflow_sla_hours",
    initial: { qualified: 48, onboarding: 120, analysis: 120, diligence: 240, in_approval: 72 },
  },
  {
    key: "workflow.task_templates",
    description: "Tasks created when a deal enters each stage: who does them, whether the stage waits for them, and target hours",
    category: "Workflow",
    schemaName: "task_templates",
    initial: {
      lead: [{ key: "qualify_lead", title: "Qualify the lead against credit policy", role: "relationship_manager", party: "platform", required: true, slaHours: 48 }],
      qualified: [
        { key: "agree_mandate", title: "Agree mandate terms and send the mandate letter", role: "relationship_manager", party: "platform", required: true },
        { key: "share_company_profile", title: "Share your company profile and funding need", role: "borrower_admin", party: "borrower", required: true, slaHours: 72 },
      ],
      mandated: [{ key: "send_onboarding_pack", title: "Send the onboarding pack to the borrower", role: "relationship_manager", party: "platform", required: true, slaHours: 24 }],
      onboarding: [
        { key: "upload_financials", title: "Upload the last three years' financial statements", role: "borrower_finance", party: "borrower", required: true },
        { key: "promoter_kyc", title: "Complete KYC for promoters and directors", role: "borrower_admin", party: "borrower", required: true },
      ],
      analysis: [{ key: "spread_financials", title: "Run data pulls and spread the financials", role: "credit_analyst", party: "platform", required: true }],
      diligence: [{ key: "collateral_diligence", title: "Complete collateral and site diligence", role: "credit_analyst", party: "platform", required: true }],
      memo_draft: [{ key: "draft_memo", title: "Draft the credit memo", role: "credit_analyst", party: "platform", required: true, slaHours: 72 }],
      in_approval: [{ key: "credit_decision", title: "Review the credit memo and decide: approve, send back or decline", role: "credit_officer", party: "platform", required: false }],
      approved: [{ key: "lender_shortlist", title: "Prepare the teaser and lender shortlist", role: "structuring_lead", party: "platform", required: true, slaHours: 48 }],
      outreach: [{ key: "teasers_ndas", title: "Send teasers and collect NDAs", role: "structuring_lead", party: "platform", required: true, slaHours: 120 }],
      lender_review: [{ key: "lender_questions", title: "Answer lender questions in the deal room", role: "structuring_lead", party: "platform", required: true, slaHours: 240 }],
      term_sheet_signed: [{ key: "closing_checklist", title: "Open the closing checklist", role: "structuring_lead", party: "platform", required: true, slaHours: 48 }],
      closing: [
        { key: "conditions_precedent", title: "Confirm the conditions precedent are met", role: "structuring_lead", party: "platform", required: true, slaHours: 120 },
        { key: "fee_invoice", title: "Raise the arrangement fee invoice", role: "finance_ops", party: "platform", required: true, slaHours: 72 },
      ],
      disbursed: [{ key: "disbursement_confirmation", title: "Record the disbursement confirmation", role: "finance_ops", party: "platform", required: true, slaHours: 48 }],
      monitoring: [{ key: "covenant_setup", title: "Set up covenant monitoring", role: "portfolio_analyst", party: "platform", required: true, slaHours: 120 }],
      renewal_due: [{ key: "renewal_review", title: "Start the renewal review", role: "portfolio_analyst", party: "platform", required: true, slaHours: 240 }],
    },
  },
  {
    key: "workflow.sla_escalation",
    description: "Who a missed task deadline goes to, and how long they get before it becomes an exception",
    category: "Workflow",
    schemaName: "sla_escalation",
    initial: {
      after_breach_hours: 24,
      default_escalation_role: "credit_head",
      escalate_to: {
        relationship_manager: "credit_head",
        credit_analyst: "credit_head",
        credit_officer: "credit_head",
        structuring_lead: "credit_head",
        portfolio_analyst: "credit_head",
        finance_ops: "risk_compliance",
        borrower_admin: "relationship_manager",
        borrower_finance: "relationship_manager",
        lender_admin: "structuring_lead",
        lender_credit: "structuring_lead",
        agency_user: "credit_analyst",
        partner_user: "relationship_manager",
      },
    },
  },
  {
    key: "controls.kri_thresholds",
    description: "Amber and red levels for each key risk indicator",
    category: "Controls",
    schemaName: "kri_thresholds",
    initial: {
      open_exceptions: { amber: 5, red: 15 },
      exceptions_over_30_days: { amber: 1, red: 5 },
      overdue_tasks: { amber: 5, red: 20 },
      sla_breaches_30_days: { amber: 5, red: 15 },
      repeat_sla_breaches_30_days: { amber: 1, red: 5 },
      guard_overrides_30_days: { amber: 2, red: 5 },
      failed_jobs_7_days: { amber: 1, red: 3 },
      reconciliation_breaks: { amber: 1, red: 3 },
    },
  },
  {
    key: "credit.qualification_checklist",
    description: "Lead qualification checklist from credit policy: amount range, eligible sectors and the questions a lead must pass",
    category: "Credit policy",
    schemaName: "qualification_checklist",
    initial: {
      min_amount_paise: "1000000000",
      max_amount_paise: "50000000000",
      sectors: ["Auto components", "Castings and forgings", "Engineering", "Food processing", "Chemicals", "Pharmaceuticals", "Plastics and packaging", "Textiles", "Electronics", "Other manufacturing"],
      items: [
        { key: "manufacturing", question: "The business is a manufacturer (not trading or services)", required: true },
        { key: "vintage", question: "At least three years of operations", required: true },
        { key: "turnover", question: "Annual turnover between ₹5 crore and ₹250 crore", required: true },
        { key: "gst_filing", question: "GST registered, with returns filed for the last 12 months", required: true },
        { key: "no_default", question: "No wilful default, NPA or settlement in the last three years", required: true },
        { key: "profitable", question: "Positive operating profit (EBITDA) in each of the last two years", required: true },
        { key: "audited", question: "Audited financial statements available for the last three years", required: true },
        { key: "collateral", question: "Collateral or guarantees are available", required: false },
      ],
    },
  },
  {
    key: "crm.mandate_terms",
    description: "Mandate letter exclusivity and validity, and the default referral fee for new partners",
    category: "Fees",
    schemaName: "mandate_terms",
    initial: { exclusivity_days: 90, validity_days: 180, default_referral_fee_bps: 25 },
  },
  {
    key: "fees.schedule",
    description: "Arrangement fee and GST rates",
    category: "Fees",
    schemaName: "fee_schedule",
    initial: { arrangement_fee_bps: 100, gst_rate_bps: 1800, minimum_fee_paise: "10000000" },
  },
  {
    key: "security.session_policy",
    description: "Idle timeouts and lockout thresholds",
    category: "Security",
    schemaName: "session_policy",
    initial: { staff_idle_minutes: 15, external_idle_minutes: 30, lockout_attempts: 5, lockout_minutes: 15 },
  },
];
