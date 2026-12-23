import { hasPermissionInActiveOrg, type Principal } from "@msme/authz";

/** Workspace screens outside the admin console, shown in the header and on each portal's home page. */
export function workspaceLinks(p: Principal) {
  const out: { key: string; href: string; label: string }[] = [];
  if (p.activeOrgType === "platform" && hasPermissionInActiveOrg(p, "deal.view")) out.push({ key: "deals", href: "/staff/deals", label: "Deals" });
  if (hasPermissionInActiveOrg(p, "task.view")) out.push({ key: "tasks", href: "/tasks", label: "Tasks" });
  return out;
}
