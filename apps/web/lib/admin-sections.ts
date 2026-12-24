import "server-only";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg, type Permission, type Principal } from "@msme/authz";
import { requireSession } from "./session";

/**
 * Admin console sections and who may open them. The console opens for anyone who can use
 * at least one section, and each page checks its own section before loading data, so a
 * role sees only what it can use instead of an error.
 */
export const ADMIN_SECTIONS = [
  { key: "overview", href: "/admin", label: "Overview", any: ["admin.access"] },
  { key: "users", href: "/admin/users", label: "Users", any: ["user.view"] },
  { key: "orgs", href: "/admin/orgs", label: "Organisations", any: ["user.view"] },
  { key: "invitations", href: "/admin/invitations", label: "Invitations", any: ["user.invite", "org.users.manage"] },
  { key: "approvals", href: "/admin/approvals", label: "Approvals", any: ["admin.access", "config.change"] },
  { key: "roles", href: "/admin/roles", label: "Roles and permissions", any: ["role.matrix.view"] },
  { key: "config", href: "/admin/config", label: "Configuration", any: ["config.view"] },
  { key: "flags", href: "/admin/flags", label: "Feature flags", any: ["admin.access"] },
  { key: "audit", href: "/admin/audit", label: "Audit log", any: ["audit.read"] },
  { key: "security", href: "/admin/security", label: "Security", any: ["security.view"] },
  { key: "health", href: "/admin/health", label: "System health", any: ["system.health.view"] },
  { key: "controls", href: "/admin/controls", label: "Control register", any: ["control.view"] },
  { key: "exceptions", href: "/admin/exceptions", label: "Exceptions", any: ["control.view"] },
  { key: "kris", href: "/admin/kris", label: "Risk indicators", any: ["control.view"] },
  { key: "consents", href: "/admin/consents", label: "Consent register", any: ["consent.view"] },
  { key: "team", href: "/admin/team", label: "Team workload", any: ["team.view"] },
  // Emails and texts the PoC would have sent (no real provider yet). They hold sign-in links and
  // codes, so only roles that can already reset a second factor may read them.
  { key: "outbox", href: "/admin/outbox", label: "Test email outbox", any: ["user.mfa.reset"] },
] as const satisfies readonly { key: string; href: string; label: string; any: readonly Permission[] }[];

export type AdminSectionKey = (typeof ADMIN_SECTIONS)[number]["key"];

/** Invitations use user.invite for staff and org.users.manage inside lender or borrower organisations. */
export function outboxEnabled() {
  return process.env.ALLOW_OUTBOX_IN_POC === "true" || ["local", "test"].includes(process.env.APP_ENV ?? "local");
}

function allowed(p: Principal, section: (typeof ADMIN_SECTIONS)[number]) {
  if (section.key === "outbox" && !outboxEnabled()) return false;
  if (section.key === "invitations") {
    return hasPermissionInActiveOrg(p, p.activeOrgType === "platform" ? "user.invite" : "org.users.manage");
  }
  return section.any.some((perm) => hasPermissionInActiveOrg(p, perm));
}

export function visibleSections(p: Principal) {
  return ADMIN_SECTIONS.filter((s) => allowed(p, s));
}

export function canOpenSection(p: Principal, key: AdminSectionKey) {
  return allowed(p, ADMIN_SECTIONS.find((s) => s.key === key)!);
}

/** Page guard: the signed-in session, or a plain 404 when the role cannot use this section. */
export async function requireSection(key: AdminSectionKey) {
  const s = await requireSession();
  if (!canOpenSection(s.principal, key)) notFound();
  return s;
}
