/** Control register seed, from the risk and control matrix (SPEC 9). Changes after seeding are tracked in the database. */
export interface ControlDef {
  code: string;
  name: string;
  objective: string;
  ownerRole: string;
  frequency: "continuous" | "daily" | "weekly" | "monthly" | "quarterly";
  kind: "automated" | "manual";
  status: "active" | "planned";
  linkedJob?: string;
  milestone?: string;
}

export const CONTROL_REGISTER: ControlDef[] = [
  { code: "AUD-01", name: "Audit log hash chain verified", objective: "Detect any change to, or removal of, audit records", ownerRole: "risk_compliance", frequency: "daily", kind: "automated", status: "active", linkedJob: "audit.verify_chain" },
  { code: "MC-01", name: "Maker and checker on controlled changes", objective: "No configuration, role or permission change takes effect without a second person", ownerRole: "risk_compliance", frequency: "continuous", kind: "automated", status: "active" },
  { code: "SOD-01", name: "Segregation of duties enforced", objective: "Preparers, originators and makers cannot approve their own work", ownerRole: "risk_compliance", frequency: "continuous", kind: "automated", status: "active" },
  { code: "MFA-01", name: "Step-up on sensitive actions", objective: "Sensitive actions need a second factor within the last 10 minutes", ownerRole: "risk_compliance", frequency: "continuous", kind: "automated", status: "active" },
  { code: "WF-01", name: "Deal stage rules", objective: "A deal moves on only when its stage tasks are done, or with a recorded override", ownerRole: "credit_head", frequency: "continuous", kind: "automated", status: "active" },
  { code: "SLA-01", name: "Task deadlines monitored", objective: "Missed deadlines escalate to a manager, and a second miss raises an exception", ownerRole: "risk_compliance", frequency: "daily", kind: "automated", status: "active", linkedJob: "workflow.sla_check" },
  { code: "EXC-01", name: "Exception ageing", objective: "Overdue exceptions escalate until someone clears them", ownerRole: "risk_compliance", frequency: "daily", kind: "automated", status: "active", linkedJob: "controls.exception_ageing" },
  { code: "KRI-01", name: "Key risk indicators measured", objective: "Indicators are measured against thresholds and red readings raise an exception", ownerRole: "risk_compliance", frequency: "daily", kind: "automated", status: "active", linkedJob: "controls.kri_snapshot" },
  { code: "ACC-01", name: "Quarterly access review", objective: "Every user's roles are reviewed and confirmed by their manager", ownerRole: "risk_compliance", frequency: "quarterly", kind: "manual", status: "active" },
  { code: "WF-02", name: "Monthly review of stage-rule overrides", objective: "Every override is reviewed by someone who did not make it", ownerRole: "risk_compliance", frequency: "monthly", kind: "manual", status: "active" },
  { code: "REC-01", name: "Deals against mandates against deal register", objective: "Every deal has a mandate and appears in the register", ownerRole: "finance_ops", frequency: "daily", kind: "automated", status: "active", linkedJob: "finance.reconcile" },
  { code: "REC-02", name: "Disbursements against invoices against receipts", objective: "Every disbursement is invoiced and every invoice is paid", ownerRole: "finance_ops", frequency: "daily", kind: "automated", status: "active", linkedJob: "finance.reconcile" },
  { code: "REC-03", name: "Referral payouts against disbursed deals and tax deducted", objective: "Partners are paid only for disbursed deals, with tax deducted", ownerRole: "finance_ops", frequency: "daily", kind: "automated", status: "active", linkedJob: "finance.reconcile" },
  { code: "DOC-01", name: "Document integrity", objective: "Files are hashed and scanned before anyone opens them; signed records are write-once", ownerRole: "risk_compliance", frequency: "continuous", kind: "automated", status: "active", linkedJob: "documents.scan_pending" },
  { code: "DATA-01", name: "Cross-checks on borrower data", objective: "GST sales, bank credits, Account Aggregator data, audited accounts and MCA filings are compared, and differences beyond tolerance raise an exception", ownerRole: "credit_head", frequency: "continuous", kind: "automated", status: "active" },
  { code: "DATA-02", name: "Fallback when a data source fails", objective: "A failed or paused source creates a task for a person to get the data by hand, and repeated failures raise an exception", ownerRole: "risk_compliance", frequency: "continuous", kind: "automated", status: "active" },
  { code: "CR-01", name: "Credit memo numbers match the data", objective: "Every number in a credit memo comes from the deal's data or matches it; a memo whose data changed cannot go to approval or be approved", ownerRole: "credit_head", frequency: "continuous", kind: "automated", status: "active" },
  { code: "CR-02", name: "Credit decisions within delegated authority", objective: "Approvals respect each approver's limit, amounts above the committee threshold need a quorate committee vote, and deviations from policy are acknowledged on the record", ownerRole: "credit_head", frequency: "continuous", kind: "automated", status: "active" },
  { code: "MON-01", name: "Covenant monitoring", objective: "Every borrower submission is tested against the deal's covenants, a breach raises an alert within the configured time, and overdue submissions are chased", ownerRole: "portfolio_analyst", frequency: "continuous", kind: "automated", status: "active", linkedJob: "monitoring.run" },
  { code: "GRV-01", name: "Complaints resolved on time", objective: "Every complaint has a time limit; an overdue complaint escalates and raises an exception", ownerRole: "risk_compliance", frequency: "daily", kind: "automated", status: "active", linkedJob: "grievances.escalate" },
  { code: "AML-01", name: "Sanctions and PEP screening", objective: "Borrowers and their people are screened; a possible match is reviewed by risk, and a confirmed match raises an exception", ownerRole: "risk_compliance", frequency: "continuous", kind: "automated", status: "active" },
  { code: "CON-01", name: "Consent before data pulls", objective: "No data is pulled without a current consent", ownerRole: "risk_compliance", frequency: "continuous", kind: "automated", status: "active", linkedJob: "consents.expire" },
];
