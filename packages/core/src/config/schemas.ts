import { z } from "zod";
import { ALL_ROLES } from "@msme/authz";
import { DEAL_STATES } from "../workflow/definition";
import { lenderProfileSchema, PROFILE_TEMPLATE } from "../lenders/profile-schema";
import { DEFAULT_PILLARS, pillarsSchema } from "../underwriting/pillars";
import { CHALLENGER_SCORECARD, CHAMPION_SCORECARD, scorecardSchema } from "../underwriting/scorecard";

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
  kri_thresholds: z
    .record(z.string(), z.object({ amber: z.number().int().min(0), red: z.number().int().min(0) }).strict())
    .superRefine((all, ctx) => {
      // For an indicator where lower is worse (a percentage on time), red sits below amber.
      for (const [key, t] of Object.entries(all)) {
        const lowerIsWorse = key.startsWith("on_time_");
        if (lowerIsWorse ? t.red > t.amber : t.red < t.amber) ctx.addIssue({ code: "custom", path: [key], message: lowerIsWorse ? "red must be at most amber" : "red must be at least amber" });
      }
    }),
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
  lender_terms: z
    .object({
      default_fee_bps: z.number().int().min(0).max(500),
      non_circumvention_months: z.number().int().min(6).max(60),
      grant_days: z.number().int().min(1).max(365),
    })
    .strict(),
  lender_profile_template: lenderProfileSchema,
  pillars: pillarsSchema,
  scorecard: scorecardSchema,
  scorecard_challenger: z.object({ enabled: z.boolean(), scorecard: scorecardSchema }).strict(),
  monitoring_rules: z
    .object({
      alert_within_hours: z.number().int().min(1).max(168),
      submission_due_days: z.number().int().min(1).max(120),
      watchlist_review_days: z.number().int().min(1).max(180),
      grievance_resolution_days: z.number().int().min(1).max(90),
      grievance_escalation_days: z.number().int().min(1).max(30),
    })
    .strict(),
  finance_rules: z
    .object({
      invoice_due_days: z.number().int().min(1).max(120),
      tds_bps: z.number().int().min(0).max(3000),
      payout_dual_approval_above_paise: paise,
      penny_name_match_pct: z.number().int().min(50).max(100),
    })
    .strict(),
  credit_policy: z
    .object({
      min_dscr: z.number().min(0).max(10),
      max_debt_to_ebitda: z.number().min(0).max(50),
      min_security_cover: z.number().min(0).max(10),
      min_bureau_score: z.number().int().min(300).max(900),
      min_vintage_years: z.number().min(0).max(50),
      min_pillar_average: z.number().min(1).max(5),
    })
    .strict(),
  credit_committee: z
    .object({ quorum: z.number().int().min(1).max(15), approvals_needed: z.number().int().min(1).max(15), decline_revisit_months: z.number().int().min(1).max(36) })
    .strict()
    .refine((v) => v.approvals_needed <= v.quorum, "Approvals needed cannot be more than the quorum"),
  underwriting_assumptions: z.object({ proposed_rate_pct: z.number().min(0).max(40), red_flag_revenue_jump_pct: z.number().min(0).max(1000) }).strict(),
  data_retry: z
    .object({
      attempts: z.number().int().min(1).max(5),
      backoff_ms: z.number().int().min(0).max(10_000),
      breaker_threshold: z.number().int().min(1).max(20),
      breaker_minutes: z.number().int().min(1).max(1440),
    })
    .strict(),
  cross_check_tolerances: z
    .object({
      gst_vs_bank_pct: z.number().min(0).max(100),
      aa_vs_upload_pct: z.number().min(0).max(100),
      audited_vs_mca_pct: z.number().min(0).max(100),
    })
    .strict(),
  consent_validity: z.record(z.string(), z.number().int().min(1).max(3650)),
  document_checklists: z.record(
    z.string(),
    z.array(z.object({ key: z.string().regex(/^[a-z0-9_]+$/), title: z.string().min(3).max(200), category: z.string().min(2).max(60), required: z.boolean() }).strict()).min(1).max(40),
  ),
  session_policy: z
    .object({
      staff_idle_minutes: z.number().int().min(5).max(60),
      external_idle_minutes: z.number().int().min(5).max(120),
      lockout_attempts: z.number().int().min(3).max(10),
      lockout_minutes: z.number().int().min(5).max(120),
    })
    .strict(),
  // Role review enhancements (docs/review/ENHANCEMENTS.md)
  data_retention: z
    .object({
      rejected_lead_contact_months: z.number().int().min(1).max(120),
      closed_deal_record_years: z.number().int().min(1).max(30),
      data_request_days: z.number().int().min(1).max(90),
    })
    .strict(),
  stage_likelihood: z.record(z.string().regex(/^[a-z_]+$/), z.number().int().min(0).max(100)),
  platform_terms: z.object({ version: z.string().min(3).max(40), title: z.string().min(3).max(120), body: z.string().min(20).max(20000) }).strict(),
  lsp_mode: z
    .object({
      enabled: z.boolean(),
      cooling_off_days: z.number().int().min(1).max(30),
      penal_charges: z.string().min(3).max(500),
      recovery: z.string().min(3).max(500),
    })
    .strict(),
  grievance_officer: z.object({ name: z.string().min(3).max(120), email: z.string().email(), escalation: z.string().min(10).max(1000) }).strict(),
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
        { key: "upload_financials", title: "Upload the documents on your checklist (completes when all are accepted)", role: "borrower_finance", party: "borrower", required: true },
        { key: "promoter_kyc", title: "Enter company, promoter and director details and give identity-check consent (completes when verified)", role: "borrower_admin", party: "borrower", required: true },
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
      on_time_pct_by_stage: { amber: 90, red: 75 },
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
    key: "lenders.agreement_terms",
    description: "Lender agreement: the arranger's fee from lenders, how long the non-circumvention lasts, and how long a deal room grant lasts",
    category: "Fees",
    schemaName: "lender_terms",
    initial: { default_fee_bps: 50, non_circumvention_months: 24, grant_days: 30 },
  },
  {
    key: "lenders.profile_template",
    description: "The starting requirement profile offered to a new lender",
    category: "Lenders",
    schemaName: "lender_profile_template",
    initial: PROFILE_TEMPLATE,
  },
  {
    key: "data.retry",
    description: "Outside data sources: tries per pull, wait between tries, and how many failures in a row pause a source and for how long",
    category: "Data",
    schemaName: "data_retry",
    initial: { attempts: 3, backoff_ms: 250, breaker_threshold: 3, breaker_minutes: 15 },
  },
  {
    key: "data.cross_check_tolerances",
    description: "How far sources may differ before a cross-check raises an exception (percent)",
    category: "Data",
    schemaName: "cross_check_tolerances",
    initial: { gst_vs_bank_pct: 25, aa_vs_upload_pct: 5, audited_vs_mca_pct: 2 },
  },
  {
    key: "underwriting.pillars",
    description: "The seven pillars of the credit assessment and each pillar's checklist questions",
    category: "Credit policy",
    schemaName: "pillars",
    initial: DEFAULT_PILLARS,
  },
  {
    key: "underwriting.scorecard",
    description: "The champion scorecard used for credit decisions: factors, bands and grades",
    category: "Credit policy",
    schemaName: "scorecard",
    initial: CHAMPION_SCORECARD,
  },
  {
    key: "underwriting.scorecard_challenger",
    description: "A challenger scorecard run alongside the champion for comparison only",
    category: "Credit policy",
    schemaName: "scorecard_challenger",
    initial: { enabled: true, scorecard: CHALLENGER_SCORECARD },
  },
  {
    key: "monitoring.rules",
    description: "How soon a covenant breach must have an alert, when quarterly figures are due after a quarter ends, watchlist reviews, and complaint time limits and escalation",
    category: "Monitoring and compliance",
    schemaName: "monitoring_rules",
    initial: { alert_within_hours: 24, submission_due_days: 45, watchlist_review_days: 30, grievance_resolution_days: 30, grievance_escalation_days: 7 },
  },
  {
    key: "finance.rules",
    description: "Invoice due days, tax deducted at source on referral fees, the payout size that needs two approvers, and the name match a penny drop needs",
    category: "Fees",
    schemaName: "finance_rules",
    initial: { invoice_due_days: 15, tds_bps: 200, payout_dual_approval_above_paise: "10000000", penny_name_match_pct: 80 },
  },
  {
    key: "credit.policy",
    description: "Credit policy limits; a memo outside them lists a deviation the approver must acknowledge",
    category: "Credit policy",
    schemaName: "credit_policy",
    initial: { min_dscr: 1.25, max_debt_to_ebitda: 4, min_security_cover: 1, min_bureau_score: 700, min_vintage_years: 3, min_pillar_average: 3 },
  },
  {
    key: "credit.committee",
    description: "Credit committee quorum and approvals needed, and how many months after a decline the borrower may apply again",
    category: "Credit policy",
    schemaName: "credit_committee",
    initial: { quorum: 2, approvals_needed: 2, decline_revisit_months: 6 },
  },
  {
    key: "underwriting.assumptions",
    description: "Underwriting assumptions: the interest rate used for DSCR with the proposed loan, and the revenue jump that raises a red flag",
    category: "Credit policy",
    schemaName: "underwriting_assumptions",
    initial: { proposed_rate_pct: 11, red_flag_revenue_jump_pct: 50 },
  },
  {
    key: "consent.validity_days",
    description: "How many days each kind of consent lasts before it expires",
    category: "Consent",
    schemaName: "consent_validity",
    initial: { kyc_verification: 365, gst_pull: 180, bureau_pull: 90, bank_statement_analysis: 180, share_with_lenders: 365 },
  },
  {
    key: "documents.checklists",
    description: "Documents each loan type needs before analysis starts; required items gate the onboarding stage",
    category: "Documents",
    schemaName: "document_checklists",
    initial: {
      "Term loan": [
        { key: "audited_financials", title: "Audited financial statements, last three years", category: "Financial statements", required: true },
        { key: "gst_returns", title: "GST returns (GSTR-3B), last 12 months", category: "GST returns", required: true },
        { key: "bank_statements", title: "Bank statements for all accounts, last 12 months", category: "Bank statements", required: true },
        { key: "itr", title: "Income tax returns, last two years", category: "Tax returns", required: true },
        { key: "constitution_docs", title: "Certificate of incorporation, MOA and AOA (or partnership deed)", category: "Constitution documents", required: true },
        { key: "board_resolution", title: "Board resolution authorising the borrowing", category: "Authorisations", required: false },
        { key: "project_report", title: "Project report with cost and funding plan", category: "Project documents", required: true },
      ],
      "Working capital": [
        { key: "audited_financials", title: "Audited financial statements, last three years", category: "Financial statements", required: true },
        { key: "gst_returns", title: "GST returns (GSTR-3B), last 12 months", category: "GST returns", required: true },
        { key: "bank_statements", title: "Bank statements for all accounts, last 12 months", category: "Bank statements", required: true },
        { key: "itr", title: "Income tax returns, last two years", category: "Tax returns", required: true },
        { key: "constitution_docs", title: "Certificate of incorporation, MOA and AOA (or partnership deed)", category: "Constitution documents", required: true },
        { key: "board_resolution", title: "Board resolution authorising the borrowing", category: "Authorisations", required: false },
        { key: "stock_debtors", title: "Stock and debtor statements, last three months", category: "Working capital statements", required: true },
      ],
      "Machinery finance": [
        { key: "audited_financials", title: "Audited financial statements, last three years", category: "Financial statements", required: true },
        { key: "gst_returns", title: "GST returns (GSTR-3B), last 12 months", category: "GST returns", required: true },
        { key: "bank_statements", title: "Bank statements for all accounts, last 12 months", category: "Bank statements", required: true },
        { key: "itr", title: "Income tax returns, last two years", category: "Tax returns", required: true },
        { key: "constitution_docs", title: "Certificate of incorporation, MOA and AOA (or partnership deed)", category: "Constitution documents", required: true },
        { key: "board_resolution", title: "Board resolution authorising the borrowing", category: "Authorisations", required: false },
        { key: "machine_quotation", title: "Supplier quotation or proforma invoice for the machinery", category: "Asset documents", required: true },
      ],
      "Supply chain finance": [
        { key: "audited_financials", title: "Audited financial statements, last three years", category: "Financial statements", required: true },
        { key: "gst_returns", title: "GST returns (GSTR-3B), last 12 months", category: "GST returns", required: true },
        { key: "bank_statements", title: "Bank statements for all accounts, last 12 months", category: "Bank statements", required: true },
        { key: "itr", title: "Income tax returns, last two years", category: "Tax returns", required: true },
        { key: "constitution_docs", title: "Certificate of incorporation, MOA and AOA (or partnership deed)", category: "Constitution documents", required: true },
        { key: "board_resolution", title: "Board resolution authorising the borrowing", category: "Authorisations", required: false },
        { key: "anchor_invoices", title: "Invoices to the anchor buyer, last six months", category: "Trade documents", required: true },
      ],
      Refinance: [
        { key: "audited_financials", title: "Audited financial statements, last three years", category: "Financial statements", required: true },
        { key: "gst_returns", title: "GST returns (GSTR-3B), last 12 months", category: "GST returns", required: true },
        { key: "bank_statements", title: "Bank statements for all accounts, last 12 months", category: "Bank statements", required: true },
        { key: "itr", title: "Income tax returns, last two years", category: "Tax returns", required: true },
        { key: "constitution_docs", title: "Certificate of incorporation, MOA and AOA (or partnership deed)", category: "Constitution documents", required: true },
        { key: "board_resolution", title: "Board resolution authorising the borrowing", category: "Authorisations", required: false },
        { key: "existing_sanctions", title: "Sanction letters and statements of the loans being refinanced", category: "Existing loans", required: true },
      ],
    },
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
  {
    key: "compliance.data_retention",
    description: "How long contact details of rejected leads and records of closed, declined or withdrawn deals are kept, and the time limit for answering a data-rights request. Placeholders until the record-keeping policy and counsel set them (SPEC 14.6).",
    category: "Monitoring and compliance",
    schemaName: "data_retention",
    initial: { rejected_lead_contact_months: 24, closed_deal_record_years: 8, data_request_days: 30 },
  },
  {
    key: "mis.stage_likelihood",
    description: "The chance, in whole percent, that a deal at each stage reaches disbursement; used for the expected-fee forecast. Placeholders until the business sets them from its own history.",
    category: "Management information",
    schemaName: "stage_likelihood",
    initial: { lead: 5, qualified: 10, mandated: 20, onboarding: 25, analysis: 30, diligence: 35, memo_draft: 40, in_approval: 50, approved: 60, outreach: 65, lender_review: 70, term_sheet_signed: 85, closing: 95 },
  },
  {
    key: "platform.terms",
    description: "Platform terms of use and privacy notice every user accepts at first sign-in; a new version asks everyone again. Placeholder text until counsel writes it.",
    category: "Legal",
    schemaName: "platform_terms",
    initial: {
      version: "poc-2026-12",
      title: "Terms of use and privacy notice (proof of concept)",
      body: "This is a proof of concept that holds synthetic data only. Do not enter real personal or financial information. The arranger uses the information you give to assess and arrange credit and shares it with lenders only with your consent, recorded in the consent register. You can see, correct or ask us to erase your personal data from the Complaints and your data page, subject to records the law requires us to keep. This text is a placeholder until counsel provides the final terms and privacy notice.",
    },
  },
  {
    key: "compliance.lsp_mode",
    description: "Whether the platform acts as a lending service provider. When on, borrowers get a key fact statement (APR, all charges, cooling-off period) with each term sheet and must acknowledge it before accepting. Off until counsel's opinion on the platform's role.",
    category: "Monitoring and compliance",
    schemaName: "lsp_mode",
    initial: { enabled: false, cooling_off_days: 3, penal_charges: "As set out in each lender's sanction letter; penal charges are not added to the interest rate.", recovery: "Recovery is done only by the lender or its disclosed recovery agents, under the lender's fair practices code." },
  },
  {
    key: "compliance.grievance_officer",
    description: "The grievance redressal officer named to borrowers, lenders and partners, and the route to escalate outside the arranger. Placeholder until the officer is appointed.",
    category: "Monitoring and compliance",
    schemaName: "grievance_officer",
    initial: { name: "Grievance Redressal Officer (to be named)", email: "grievance@arranger.example.test", escalation: "If your complaint is not resolved within 30 days, or you are not satisfied with the answer, you can escalate it to the regulator's complaint system that applies to your lender. The final route is set once the arranger's regulatory status is confirmed." },
  },
];
