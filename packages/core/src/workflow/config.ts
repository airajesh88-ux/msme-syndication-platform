import { organizations, type Tx } from "@msme/db";
import { eq } from "drizzle-orm";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import type { DealState } from "./definition";

export interface TaskTemplate {
  key: string;
  title: string;
  role: string;
  party: "platform" | "borrower";
  required: boolean;
  slaHours?: number;
}
export interface EscalationConfig {
  after_breach_hours: number;
  escalate_to: Record<string, string>;
  default_escalation_role: string;
}

const initial = <T>(key: string) => CONFIG_ITEMS.find((c) => c.key === key)!.initial as T;

/** Reads the approved, effective configuration, falling back to the seeded defaults. */
export async function workflowConfig(tx: Tx, at = new Date()) {
  const [tpl, sla, esc] = await Promise.all([
    getEffectiveConfigTx(tx, "workflow.task_templates", at),
    getEffectiveConfigTx(tx, "workflow.sla_hours", at),
    getEffectiveConfigTx(tx, "workflow.sla_escalation", at),
  ]);
  const templates = (tpl?.value ?? initial("workflow.task_templates")) as Partial<Record<DealState, TaskTemplate[]>>;
  const stageHours = (sla?.value ?? initial("workflow.sla_hours")) as Record<string, number>;
  const escalation = (esc?.value ?? initial("workflow.sla_escalation")) as EscalationConfig;
  return {
    templates,
    escalation,
    /** Task target: its own hours, else the stage's hours, else 72. */
    hoursFor: (state: string, t: { slaHours?: number }) => t.slaHours ?? stageHours[state] ?? 72,
    escalationRoleFor: (role: string) => escalation.escalate_to[role] ?? escalation.default_escalation_role,
  };
}

export async function platformOrgId(tx: Tx) {
  const [p] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.type, "platform")).limit(1);
  if (!p) throw new Error("No platform organisation");
  return p.id;
}
