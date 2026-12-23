import { z } from "zod";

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
