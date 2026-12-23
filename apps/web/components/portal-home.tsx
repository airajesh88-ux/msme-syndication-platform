import { ROLES, rolesInActiveOrg } from "@msme/authz";
import type { SessionState } from "@/lib/session";
import { AppShell } from "./app-shell";
import { Card } from "./ui";

type Ok = Extract<SessionState, { kind: "ok" }>;

export function PortalHome({ s, title, upcoming }: { s: Ok; title: string; upcoming: string[] }) {
  const roles = rolesInActiveOrg(s.principal).map((m) => ROLES[m.roleKey]?.name ?? m.roleKey);
  const perms = new Set(rolesInActiveOrg(s.principal).flatMap((m) => [...(s.principal.rolePermissions.get(m.roleKey) ?? [])]));
  return (
    <AppShell s={s}>
      <h1>{title}</h1>
      <p className="mt-1 text-sm text-slate-600">Signed in as {s.user.email} with {roles.join(", ")}.</p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Card title="What you can do">
          <ul className="flex flex-wrap gap-1 text-xs">
            {[...perms].sort().map((p) => <li key={p}><code>{p}</code></li>)}
          </ul>
        </Card>
        <Card title="Coming in later milestones">
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">{upcoming.map((u) => <li key={u}>{u}</li>)}</ul>
        </Card>
      </div>
    </AppShell>
  );
}
