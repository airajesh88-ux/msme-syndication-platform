import Link from "next/link";
import { PERMISSIONS, ROLES, rolesInActiveOrg, type Permission } from "@msme/authz";
import { visibleSections } from "@/lib/admin-sections";
import { workspaceLinks } from "@/lib/workspace";
import type { SessionState } from "@/lib/session";
import { AppShell } from "./app-shell";
import { Card } from "./ui";

type Ok = Extract<SessionState, { kind: "ok" }>;

export function PortalHome({ s, title, upcoming = [], intro }: { s: Ok; title: string; upcoming?: string[]; intro?: React.ReactNode }) {
  const roles = rolesInActiveOrg(s.principal).map((m) => ROLES[m.roleKey]?.name ?? m.roleKey);
  const perms = [...new Set(rolesInActiveOrg(s.principal).flatMap((m) => [...(s.principal.rolePermissions.get(m.roleKey) ?? [])]))] as Permission[];
  const described = perms
    .map((p) => PERMISSIONS[p]?.description ?? p)
    .sort((a, b) => a.localeCompare(b));
  const tools = [...workspaceLinks(s.principal), ...visibleSections(s.principal), { key: "security", href: "/security", label: "Your sign-in and security settings" }];
  return (
    <AppShell s={s}>
      <h1>{title}</h1>
      <p className="mt-1 text-sm text-slate-600">Signed in as {s.user.email} with {roles.join(", ")}.</p>
      {intro && <div className="mt-4">{intro}</div>}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <Card title="Open now">
          <ul className="space-y-1 text-sm">
            {tools.map((t) => (
              <li key={t.href}><Link className="text-blue-700 underline" href={t.href}>{t.label}</Link></li>
            ))}
          </ul>
        </Card>
        <Card title="What your role allows">
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
            {described.map((d) => <li key={d}>{d}</li>)}
          </ul>
        </Card>
        {upcoming.length > 0 && (
          <Card title="Coming in later milestones">
            <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">{upcoming.map((u) => <li key={u}>{u}</li>)}</ul>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
