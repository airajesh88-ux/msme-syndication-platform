import type { Permission } from "@msme/authz";

/** Deal state machine (SPEC 6.1). */
export const DEAL_STATES = [
  "lead", "qualified", "mandated", "onboarding", "analysis", "diligence", "memo_draft", "in_approval", "approved",
  "outreach", "lender_review", "term_sheet_signed", "closing", "disbursed", "monitoring", "renewal_due", "closed",
] as const;
export const EXIT_STATES = ["declined", "withdrawn", "dropped_by_lenders"] as const;
export type MainState = (typeof DEAL_STATES)[number];
export type ExitState = (typeof EXIT_STATES)[number];
export type DealState = MainState | ExitState;
export const ALL_DEAL_STATES: readonly DealState[] = [...DEAL_STATES, ...EXIT_STATES];

export const TERMINAL_STATES: readonly DealState[] = ["closed", ...EXIT_STATES];

export const STATE_LABELS: Record<DealState, string> = {
  lead: "Lead",
  qualified: "Qualified",
  mandated: "Mandated",
  onboarding: "Borrower onboarding",
  analysis: "Analysis",
  diligence: "Diligence",
  memo_draft: "Credit memo draft",
  in_approval: "In approval",
  approved: "Approved",
  outreach: "Lender outreach",
  lender_review: "Lender review",
  term_sheet_signed: "Term sheet signed",
  closing: "Closing",
  disbursed: "Disbursed",
  monitoring: "Monitoring",
  renewal_due: "Renewal due",
  closed: "Closed",
  declined: "Declined",
  withdrawn: "Withdrawn",
  dropped_by_lenders: "Dropped by lenders",
};

export type TransitionKind = "forward" | "send_back" | "loop" | "exit";

export interface TransitionDef {
  from: DealState;
  to: DealState;
  kind: TransitionKind;
  /** Permission the actor needs in the platform organisation. */
  permission: Permission;
  label: string;
  /** Forward moves need the current stage's required tasks to be done (or an override). */
  guarded: boolean;
  /** A reason must be written down (exits, send-backs, declines). */
  reasonRequired: boolean;
}

/** Who moves a deal out of each stage. */
const FORWARD_PERMISSION: Record<Exclude<MainState, "closed">, Permission> = {
  lead: "lead.manage",
  qualified: "deal.create",
  mandated: "deal.create",
  onboarding: "deal.create",
  analysis: "data.pull",
  diligence: "memo.prepare",
  memo_draft: "memo.prepare",
  in_approval: "memo.approve",
  approved: "matching.manage",
  outreach: "matching.manage",
  lender_review: "deal_room.manage",
  term_sheet_signed: "deal_room.manage",
  closing: "deal_room.manage",
  disbursed: "monitoring.manage",
  monitoring: "monitoring.manage",
  renewal_due: "monitoring.manage",
};

function build(): TransitionDef[] {
  const out: TransitionDef[] = [];
  for (let i = 0; i < DEAL_STATES.length - 1; i++) {
    const from = DEAL_STATES[i]!;
    const to = DEAL_STATES[i + 1]!;
    if (from === "monitoring") continue; // monitoring → renewal_due and → closed are added below
    out.push({
      from,
      to,
      kind: "forward",
      permission: FORWARD_PERMISSION[from as Exclude<MainState, "closed">],
      label: from === "in_approval" ? "Approve" : `Move to ${STATE_LABELS[to]}`,
      guarded: true,
      reasonRequired: false,
    });
  }
  out.push(
    { from: "monitoring", to: "renewal_due", kind: "forward", permission: "monitoring.manage", label: "Mark renewal due", guarded: true, reasonRequired: false },
    { from: "monitoring", to: "closed", kind: "forward", permission: "monitoring.manage", label: "Close (repaid)", guarded: true, reasonRequired: true },
    { from: "renewal_due", to: "monitoring", kind: "loop", permission: "monitoring.manage", label: "Renewed: back to monitoring", guarded: true, reasonRequired: true },
    { from: "in_approval", to: "memo_draft", kind: "send_back", permission: "memo.approve", label: "Send back to the analyst", guarded: false, reasonRequired: true },
    { from: "in_approval", to: "declined", kind: "exit", permission: "memo.approve", label: "Decline", guarded: false, reasonRequired: true },
    { from: "lead", to: "declined", kind: "exit", permission: "lead.manage", label: "Decline", guarded: false, reasonRequired: true },
    { from: "qualified", to: "declined", kind: "exit", permission: "lead.manage", label: "Decline", guarded: false, reasonRequired: true },
    { from: "outreach", to: "dropped_by_lenders", kind: "exit", permission: "matching.manage", label: "Dropped by lenders", guarded: false, reasonRequired: true },
    { from: "lender_review", to: "dropped_by_lenders", kind: "exit", permission: "matching.manage", label: "Dropped by lenders", guarded: false, reasonRequired: true },
  );
  // The borrower or the platform can withdraw any deal that has not yet disbursed.
  for (const from of DEAL_STATES.slice(0, DEAL_STATES.indexOf("disbursed"))) {
    out.push({ from, to: "withdrawn", kind: "exit", permission: "deal.create", label: "Withdraw", guarded: false, reasonRequired: true });
  }
  return out;
}

export const DEAL_TRANSITIONS: readonly TransitionDef[] = build();

export function findTransition(from: string, to: string): TransitionDef | undefined {
  return DEAL_TRANSITIONS.find((t) => t.from === from && t.to === to);
}

export function transitionsFrom(from: string): TransitionDef[] {
  return DEAL_TRANSITIONS.filter((t) => t.from === from);
}

export function isDealState(s: string): s is DealState {
  return (ALL_DEAL_STATES as readonly string[]).includes(s);
}

/** Reason categories a declined borrower is told, each with what it can do (role review BOR-5). */
export const DECLINE_REASONS = {
  thin_security: { label: "Security cover too thin", advice: "More collateral or a guarantee could change the answer." },
  weak_cash_flow: { label: "Cash flow does not cover the repayments", advice: "A smaller amount, a longer tenor or a further year of figures could change the answer." },
  high_leverage: { label: "Existing borrowing is already high", advice: "Reducing current debt, or adding equity, could change the answer." },
  documents: { label: "Documents incomplete or inconsistent", advice: "Your relationship manager will list what was missing or did not match." },
  outside_policy: { label: "Outside the lenders' policy (sector, size or tenor)", advice: "Your relationship manager can tell you which lenders might fit later." },
  other: { label: "Another reason", advice: "Your relationship manager will explain the reason and what could change it." },
} as const;
export type DeclineReason = keyof typeof DECLINE_REASONS;
export const declineKey = (c?: string | null): DeclineReason => (c && c in DECLINE_REASONS ? (c as DeclineReason) : "other");
