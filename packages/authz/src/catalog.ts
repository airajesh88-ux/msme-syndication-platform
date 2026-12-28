import type { OrgType } from "@msme/db/schema";

/** Permission catalogue (SPEC 5.4). stepUp = needs fresh MFA within 10 minutes (SPEC 5.2). */
export const PERMISSIONS = {
  // Admin console and identity
  "admin.access": { description: "Open the admin console", stepUp: false },
  "org.create": { description: "Create organisations", stepUp: false },
  "org.update": { description: "Suspend or rename organisations", stepUp: false },
  "user.view": { description: "View users and memberships", stepUp: false },
  "user.invite": { description: "Invite users into an organisation", stepUp: false },
  "user.deactivate": { description: "Deactivate or reactivate users", stepUp: true },
  "user.force_signout": { description: "Sign a user out of every session", stepUp: false },
  "user.mfa.reset": { description: "Reset a user's second factor", stepUp: true },
  "user.role.assign": { description: "Propose a role assignment or removal", stepUp: true },
  "user.role.approve": { description: "Approve a privileged role assignment (checker)", stepUp: true },
  "role.matrix.view": { description: "View the role and permission matrix", stepUp: false },
  "role.matrix.change": { description: "Propose a change to role permissions", stepUp: true },
  "role.matrix.approve": { description: "Approve a change to role permissions (checker)", stepUp: true },
  "config.view": { description: "View configuration", stepUp: false },
  "config.change": { description: "Propose a configuration change", stepUp: true },
  "config.approve": { description: "Approve a configuration change (checker)", stepUp: true },
  "feature_flag.change": { description: "Turn feature flags on or off", stepUp: true },
  "audit.read": { description: "Search the audit log", stepUp: false },
  "audit.verify": { description: "Verify the audit hash chain", stepUp: false },
  "audit.export": { description: "Export audit records", stepUp: true },
  "security.view": { description: "View sessions, failed sign-ins and break-glass use", stepUp: false },
  "security.ip_allowlist.change": { description: "Change the admin IP allowlist", stepUp: true },
  "system.health.view": { description: "View jobs, queues and integration errors", stepUp: false },
  "job.retry": { description: "Retry a failed job", stepUp: false },
  "view_as.start": { description: "Start read-only view-as with a reason", stepUp: true },
  "data.export": { description: "Export business data", stepUp: true },
  // Business (later milestones; listed now so the matrix and SoD rules are complete)
  "lead.manage": { description: "Create and work leads", stepUp: false },
  "deal.create": { description: "Create deals", stepUp: false },
  "deal.view": { description: "View deals", stepUp: false },
  "borrower.view": { description: "View borrower records", stepUp: false },
  "data.pull": { description: "Run data pulls with consent", stepUp: false },
  "memo.prepare": { description: "Prepare credit memos", stepUp: false },
  "memo.approve": { description: "Approve credit within delegated limit", stepUp: true },
  "credit.vote": { description: "Vote in credit committee", stepUp: true },
  "exception.clear": { description: "Clear control exceptions", stepUp: false },
  "control.manage": { description: "Manage control register and tests", stepUp: false },
  "control.view": { description: "View the controls hub: controls, exceptions and risk indicators", stepUp: false },
  "workflow.override": { description: "Move a deal on when a stage rule is not met, with a recorded reason", stepUp: true },
  "task.assign": { description: "Add tasks to deals for staff, borrowers, lenders or agencies", stepUp: false },
  "matching.manage": { description: "Run matching, teasers and allocations", stepUp: false },
  "deal_room.manage": { description: "Manage deal rooms", stepUp: false },
  "monitoring.manage": { description: "Manage covenants and alerts", stepUp: false },
  "report.prepare": { description: "Prepare lender reports", stepUp: false },
  "report.release": { description: "Release lender reports", stepUp: true },
  "invoice.manage": { description: "Create fee invoices and receipts", stepUp: false },
  "bank_account.change": { description: "Add or change payee bank accounts", stepUp: true },
  "payout.create": { description: "Create payouts (maker)", stepUp: false },
  "payout.approve": { description: "Approve payouts (checker)", stepUp: true },
  "recon.run": { description: "Run and review reconciliations", stepUp: false },
  "org.users.manage": { description: "Invite and remove users in your own organisation", stepUp: false },
  "deal_room.view": { description: "View deal rooms you have been granted", stepUp: false },
  "commitment.make": { description: "Make lender commitments", stepUp: true },
  "lender.profile.edit": { description: "Edit lender requirement profile", stepUp: false },
  "document.upload": { description: "Upload documents", stepUp: false },
  "document.sign": { description: "Sign documents", stepUp: true },
  "consent.manage": { description: "Give and withdraw consents", stepUp: false },
  "task.view": { description: "View own tasks", stepUp: false },
  "lead.refer": { description: "Refer leads", stepUp: false },
  "document.review": { description: "Accept or reject documents a borrower uploaded", stepUp: false },
  "consent.view": { description: "View the consent register and data pulls", stepUp: false },
  "partner.manage": { description: "Onboard referral partners and set their fee", stepUp: false },
  "partner.agreement.sign": { description: "Accept your organisation's referral agreement", stepUp: false },
  "lender.manage": { description: "Onboard lenders, run their entity checks, issue agreements, suspend", stepUp: false },
  "lender.view": { description: "View lenders, their agreements and requirement profiles", stepUp: false },
  "lender.profile.view": { description: "View your own organisation's lender record and profile", stepUp: false },
  "lender.profile.approve": { description: "Approve a lender's requirement profile change (checker)", stepUp: true },
  "lender.agreement.sign": { description: "Sign your organisation's fee and non-circumvention agreement", stepUp: true },
  "underwriting.edit": { description: "Spread financials, assess pillars, run scorecards, keep the collateral register and field visits", stepUp: false },
  "agency.assign": { description: "Give valuation, legal or technical work to an outside agency and accept its report", stepUp: false },
  "fraud.clear": { description: "Clear a fraud or red-flag check with a note", stepUp: false },
  "lender_list.approve": { description: "Approve or exclude the lenders proposed for your company's deal", stepUp: false },
  "nda.sign": { description: "Sign the non-disclosure agreement for a deal your organisation was offered", stepUp: true },
  "question.answer": { description: "Answer lender questions about your company's deal", stepUp: false },
  "term_sheet.accept": { description: "Accept the term sheet for your company's deal", stepUp: true },
  "submission.make": { description: "Submit your company's periodic figures and documents", stepUp: false },
  "grievance.raise": { description: "Raise a complaint and follow it", stepUp: false },
  "grievance.manage": { description: "Handle complaints within their time limits", stepUp: false },
  "waiver.consent": { description: "Consent to, or refuse, a covenant waiver on a deal the lender funded", stepUp: true },
  "legal_hold.manage": { description: "Place or release a legal hold that stops records being deleted", stepUp: true },
  "screening.run": { description: "Run sanctions and PEP screening on a borrower and its people", stepUp: false },
  "screening.review": { description: "Clear or confirm a possible sanctions or PEP match", stepUp: false },
  "mis.view": { description: "View management dashboards", stepUp: false },
  "disbursement.confirm": { description: "Confirm your organisation's disbursement on a deal", stepUp: true },
  "agency.task.work": { description: "Work assigned agency tasks", stepUp: false },
  // Role review enhancements (docs/review/ENHANCEMENTS.md)
  "task.reassign": { description: "Reassign tasks to a named person, or hand all of one person's tasks to another", stepUp: false },
  "deal.reassign": { description: "Change a deal's relationship manager", stepUp: false },
  "team.view": { description: "View the team's workload: open tasks per person and role", stepUp: false },
  // Self sign-up (onboarding redesign)
  "signup.review": { description: "Review self sign-ups: approve a new borrower, lender or partner profile, or turn it down with a reason", stepUp: false },
  // C-level approvals
  "signup.approve_sole": { description: "Approve a borrower or lender sign-up alone, with no second check (C-level; every use is logged and sent to risk and compliance)", stepUp: true },
  "executive.appoint": { description: "Propose a new C-level executive account (a second person checks it)", stepUp: true },
  "partner.view": { description: "View referral partners, their agreements, contacts and referrals", stepUp: false },
} as const satisfies Record<string, { description: string; stepUp: boolean }>;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

interface RoleDef {
  orgType: OrgType;
  name: string;
  description: string;
  privileged: boolean;
  /** Read-only roles may only hold permissions listed in READ_ONLY_PERMISSIONS. */
  readOnly?: boolean;
  permissions: Permission[] | "*";
}

export const READ_ONLY_PERMISSIONS: Permission[] = [
  "admin.access", "user.view", "role.matrix.view", "config.view", "audit.read", "audit.verify",
  "security.view", "system.health.view", "deal.view", "borrower.view", "task.view", "deal_room.view", "control.view", "consent.view", "lender.view", "lender.profile.view", "mis.view",
  "team.view", "partner.view",
];

/** Roles and their seeded permissions (SPEC 5.3). Changes after seeding go through maker and checker. */
export const ROLES = {
  super_admin: { orgType: "platform", name: "Super admin (break-glass)", description: "Emergency only; every use alerts risk and compliance", privileged: true, permissions: "*" },
  platform_admin: {
    orgType: "platform", name: "Platform admin", description: "Users, organisations, technical settings", privileged: true,
    permissions: ["admin.access", "org.create", "org.update", "user.view", "user.invite", "user.deactivate", "user.force_signout", "user.mfa.reset",
      "user.role.assign", "user.role.approve", "role.matrix.view", "role.matrix.change", "config.view", "feature_flag.change", "control.view", "partner.manage", "partner.view", "lender.manage", "lender.view", "audit.read",
      "audit.verify", "security.view", "security.ip_allowlist.change", "system.health.view", "job.retry", "signup.review"],
  },
  relationship_manager: {
    orgType: "platform", name: "Relationship manager", description: "Leads, borrower contacts, deal creation, tasks", privileged: false,
    permissions: ["lead.manage", "deal.create", "deal.view", "borrower.view", "task.view", "user.invite", "task.assign", "partner.manage", "partner.view", "document.review", "consent.view", "lender.view", "signup.review"],
  },
  credit_analyst: {
    orgType: "platform", name: "Credit analyst", description: "Data pulls, spreading, pillar assessments, memo drafts", privileged: false,
    permissions: ["deal.view", "borrower.view", "data.pull", "memo.prepare", "task.view", "task.assign", "document.review", "consent.view", "lender.view", "underwriting.edit", "agency.assign", "screening.run"],
  },
  credit_officer: {
    orgType: "platform", name: "Credit officer", description: "Recommend and approve within delegated limit", privileged: true,
    permissions: ["deal.view", "borrower.view", "memo.approve", "exception.clear", "control.view", "task.view", "fraud.clear"],
  },
  credit_committee_member: {
    orgType: "platform", name: "Credit committee member", description: "Vote on committee deals", privileged: true,
    permissions: ["deal.view", "borrower.view", "credit.vote", "task.view"],
  },
  credit_head: {
    orgType: "platform", name: "Credit head", description: "Propose credit policy changes; approve within higher limit", privileged: true,
    permissions: ["deal.view", "borrower.view", "memo.approve", "credit.vote", "config.view", "config.change", "exception.clear", "control.view", "workflow.override", "task.view", "task.assign", "lender.view", "agency.assign", "fraud.clear", "report.release", "mis.view"],
  },
  structuring_lead: {
    orgType: "platform", name: "Structuring lead", description: "Matching, teasers, deal room, allocations, term sheets", privileged: false,
    permissions: ["deal.view", "borrower.view", "matching.manage", "deal_room.manage", "task.view", "task.assign", "lender.manage", "lender.view", "lender.profile.approve", "mis.view"],
  },
  portfolio_analyst: {
    orgType: "platform", name: "Portfolio analyst", description: "Monitoring, covenants, alerts, lender reports", privileged: false,
    permissions: ["deal.view", "borrower.view", "monitoring.manage", "report.prepare", "report.release", "task.view", "task.assign", "mis.view"],
  },
  finance_ops: {
    orgType: "platform", name: "Finance operations", description: "Invoices, payouts as maker, reconciliations", privileged: true,
    permissions: ["invoice.manage", "payout.create", "payout.approve", "bank_account.change", "recon.run", "task.view", "mis.view"],
  },
  risk_compliance: {
    orgType: "platform", name: "Risk and compliance", description: "Controls, exceptions, KYC/AML review, grievances; independent checker", privileged: true,
    permissions: ["admin.access", "user.view", "user.role.approve", "role.matrix.view", "role.matrix.approve", "config.view", "config.approve",
      "control.manage", "control.view", "consent.view", "lender.view", "partner.view", "lender.profile.approve", "fraud.clear", "exception.clear", "audit.read", "audit.verify", "audit.export", "security.view", "system.health.view", "deal.view", "borrower.view", "task.view", "grievance.manage", "screening.run", "screening.review", "mis.view", "legal_hold.manage", "signup.review"],
  },
  auditor: {
    orgType: "platform", name: "Auditor", description: "Read-only access to everything including the audit log", privileged: true, readOnly: true,
    permissions: ["admin.access", "user.view", "role.matrix.view", "config.view", "audit.read", "audit.verify", "security.view", "system.health.view", "deal.view", "borrower.view", "control.view", "consent.view", "lender.view", "partner.view", "mis.view"],
  },
  support: {
    orgType: "platform", name: "Support", description: "Borrower and lender help; read-only view-as with a reason", privileged: false, readOnly: false,
    permissions: ["view_as.start", "user.view", "deal.view", "borrower.view", "task.view"],
  },
  executive: {
    orgType: "platform", name: "Executive", description: "CEO and COO: dashboards, risk indicators, exceptions and deals, read only; no audit log, no changes", privileged: false, readOnly: true,
    permissions: ["deal.view", "control.view", "mis.view", "lender.view", "partner.view", "team.view", "task.view"],
  },
  c_level_executive: {
    orgType: "platform", name: "C-level executive", description: "CEO, COO or CFO: approves borrower and lender sign-ups alone, sees every lender, borrower and partner, and proposes other C-level accounts", privileged: true,
    permissions: ["signup.review", "signup.approve_sole", "executive.appoint", "deal.view", "borrower.view", "lender.view", "partner.view", "consent.view", "control.view", "mis.view", "team.view", "task.view"],
  },
  operations_head: {
    orgType: "platform", name: "Head of operations", description: "Team workload, task reassignment and hand-overs, deal owner changes", privileged: false,
    permissions: ["deal.view", "borrower.view", "task.view", "task.assign", "task.reassign", "deal.reassign", "team.view", "control.view", "mis.view"],
  },
  sales_head: {
    orgType: "platform", name: "Head of sales", description: "Every relationship manager's leads and pipeline, referral partners, deal owner changes", privileged: false,
    permissions: ["lead.manage", "deal.view", "borrower.view", "task.view", "task.reassign", "deal.reassign", "team.view", "partner.manage", "partner.view", "mis.view", "lender.view", "signup.review"],
  },
  legal_counsel: {
    orgType: "platform", name: "Legal counsel", description: "Signed documents and agreements for legal review; places and releases legal holds, and changes nothing else", privileged: false,
    permissions: ["deal.view", "borrower.view", "lender.view", "partner.view", "consent.view", "task.view", "control.view", "legal_hold.manage"],
  },
  inspector: {
    orgType: "platform", name: "Inspector", description: "A regulator's or outside auditor's read-only access for a fixed period; every read of borrower data is logged", privileged: true, readOnly: true,
    permissions: ["audit.read", "audit.verify", "deal.view", "borrower.view", "control.view", "consent.view", "lender.view", "mis.view"],
  },
  lender_admin: {
    orgType: "lender", name: "Lender admin", description: "Manages own lender organisation and profile", privileged: true,
    permissions: ["org.users.manage", "deal_room.view", "commitment.make", "lender.profile.edit", "lender.profile.view", "lender.agreement.sign", "nda.sign", "disbursement.confirm", "task.view", "grievance.raise", "waiver.consent"],
  },
  lender_credit: { orgType: "lender", name: "Lender credit", description: "Reviews deals and commits", privileged: false, permissions: ["deal_room.view", "commitment.make", "lender.profile.view", "nda.sign", "disbursement.confirm", "task.view", "grievance.raise", "waiver.consent"] },
  lender_viewer: { orgType: "lender", name: "Lender viewer", description: "Read-only deal room access", privileged: false, readOnly: true, permissions: ["deal_room.view", "lender.profile.view", "task.view"] },
  borrower_admin: {
    orgType: "borrower", name: "Borrower admin", description: "Manages own company users, consents and documents", privileged: true,
    permissions: ["org.users.manage", "document.upload", "document.sign", "consent.manage", "task.view", "lender_list.approve", "question.answer", "term_sheet.accept", "submission.make", "grievance.raise"],
  },
  borrower_finance: { orgType: "borrower", name: "Borrower finance", description: "Uploads documents and answers tasks", privileged: false, permissions: ["document.upload", "task.view", "question.answer", "submission.make", "grievance.raise"] },
  guarantor: { orgType: "borrower", name: "Guarantor", description: "Sees only consents and documents they must sign", privileged: false, permissions: ["document.sign", "consent.manage"] },
  partner_user: { orgType: "partner", name: "Partner user", description: "Refers leads and sees their status", privileged: false, permissions: ["lead.refer", "partner.agreement.sign", "task.view", "grievance.raise"] },
  agency_user: { orgType: "agency", name: "Agency user", description: "Works assigned files and tasks", privileged: false, permissions: ["agency.task.work", "task.view"] },
} as const satisfies Record<string, RoleDef>;

export type RoleKey = keyof typeof ROLES;
export const ALL_ROLES = Object.keys(ROLES) as RoleKey[];

export function seededPermissionsFor(role: RoleKey): Permission[] {
  const def = ROLES[role] as RoleDef;
  return def.permissions === "*" ? ALL_PERMISSIONS : def.permissions;
}

/** Which permission a checker needs, per change request type (SPEC 9). */
export const CHECKER_PERMISSION: Record<string, Permission> = {
  "membership.assign": "user.role.approve",
  "membership.revoke": "user.role.approve",
  "invitation.privileged": "user.role.approve",
  "signup.approve": "user.role.approve",
  "role_matrix.change": "role.matrix.approve",
  "config.change": "config.approve",
  "lender_profile.change": "lender.profile.approve",
};

/**
 * A second permission that may also check a change type. A C-level executive may complete a
 * borrower or lender sign-up that a reviewer has already sent for its second check.
 */
export const ALT_CHECKER_PERMISSION: Partial<Record<string, Permission>> = {
  "signup.approve": "signup.approve_sole",
};

/** The C-level role. Who may propose one is limited (see core/admin/executives.ts). */
export const C_LEVEL_ROLE = "c_level_executive" as const;

/** Second factor rules by organisation type (SPEC 5.2). */
export const MFA_POLICY: Record<OrgType, { required: boolean | "admin_only"; idleMinutes: number; absoluteHours: number }> = {
  platform: { required: true, idleMinutes: 15, absoluteHours: 10 },
  lender: { required: true, idleMinutes: 30, absoluteHours: 12 },
  borrower: { required: "admin_only", idleMinutes: 30, absoluteHours: 12 },
  partner: { required: false, idleMinutes: 30, absoluteHours: 12 },
  agency: { required: true, idleMinutes: 30, absoluteHours: 12 },
};
