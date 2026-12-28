import { hasPermissionInActiveOrg, type Principal } from "@msme/authz";

/** Workspace screens outside the admin console, shown in the header and on each portal's home page. */
export function workspaceLinks(p: Principal) {
  const out: { key: string; href: string; label: string }[] = [];
  const has = (perm: Parameters<typeof hasPermissionInActiveOrg>[1]) => hasPermissionInActiveOrg(p, perm);
  if (p.activeOrgType === "platform") {
    if (has("signup.review")) out.push({ key: "signups", href: "/staff/signups", label: "Sign-ups" });
    if (has("lead.manage")) out.push({ key: "leads", href: "/staff/leads", label: "Leads" });
    if (has("deal.view")) out.push({ key: "deals", href: "/staff/deals", label: "Deals" });
    if (has("borrower.view")) out.push({ key: "borrowers", href: "/staff/borrowers", label: "Borrowers" });
    if (has("partner.manage") || has("partner.view")) out.push({ key: "partners", href: "/staff/partners", label: "Partners" });
    if (has("lender.view")) out.push({ key: "lenders", href: "/staff/lenders", label: "Lenders" });
    if (has("executive.appoint") || has("user.role.approve")) out.push({ key: "executives", href: "/staff/executives", label: "C-level accounts" });
    if (has("invoice.manage")) out.push({ key: "finance", href: "/staff/finance", label: "Finance" });
    if (has("grievance.manage") || has("screening.review")) out.push({ key: "compliance", href: "/staff/compliance", label: "Compliance" });
    if (has("mis.view")) out.push({ key: "mis", href: "/staff/mis", label: "MIS" });
    if (has("view_as.start")) out.push({ key: "support", href: "/staff/support", label: "Support" });
  }
  if (p.activeOrgType === "lender" && has("lender.profile.view")) {
    out.push({ key: "onboarding", href: "/lender/onboarding", label: "Onboarding" });
    out.push({ key: "profile", href: "/lender/profile", label: "Requirement profile" });
  }
  if (p.activeOrgType === "lender" && has("deal_room.view")) {
    out.push({ key: "opportunities", href: "/lender/deals", label: "Opportunities" });
    out.push({ key: "portfolio", href: "/lender/portfolio", label: "Portfolio" });
  }
  if (p.activeOrgType === "borrower") {
    const admin = p.memberships.some((m) => m.orgId === p.activeOrgId && m.roleKey === "borrower_admin");
    if (admin) out.push({ key: "company", href: "/borrower/company", label: "Company" });
    if (has("consent.manage")) out.push({ key: "consents", href: "/borrower/consents", label: "Consents" });
    if (has("document.upload")) out.push({ key: "documents", href: "/borrower/documents", label: "Documents" });
    if (has("document.sign")) out.push({ key: "mandates", href: "/borrower/mandates", label: "Mandate letters" });
    if (has("lender_list.approve") || has("question.answer")) out.push({ key: "lenders", href: "/borrower/lenders", label: "Lenders" });
    if (admin || has("question.answer")) out.push({ key: "invoices", href: "/borrower/invoices", label: "Closing and invoices" });
    if (has("submission.make")) out.push({ key: "monitoring", href: "/borrower/monitoring", label: "Quarterly figures" });
  }
  if (p.activeOrgType !== "platform" && has("grievance.raise")) out.push({ key: "grievances", href: "/grievances", label: "Complaints" });
  if (has("task.view")) out.push({ key: "tasks", href: "/tasks", label: "Tasks" });
  return out;
}
