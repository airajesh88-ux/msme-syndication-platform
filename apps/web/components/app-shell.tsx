import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ROLES } from "@msme/authz";
import { visibleSections } from "@/lib/admin-sections";
import { workspaceLinks } from "@/lib/workspace";
import type { SessionState } from "@/lib/session";
import { ACTIVE_ORG_COOKIE, homeFor, requireSession } from "@/lib/session";
import { SignOutButton } from "./sign-out-button";

type Ok = Extract<SessionState, { kind: "ok" }>;

async function switchOrg(fd: FormData) {
  "use server";
  // Only an organisation the signed-in person belongs to (the session falls back anyway; this keeps junk out of the cookie).
  const s = await requireSession();
  const orgId = String(fd.get("orgId") ?? "");
  if (!s.orgs.some((o) => o.orgId === orgId)) redirect("/");
  const jar = await cookies();
  jar.set(ACTIVE_ORG_COOKIE, orgId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  redirect("/");
}

export function AppShell({ s, children }: { s: Ok; children: React.ReactNode }) {
  const active = s.orgs.find((o) => o.orgId === s.principal.activeOrgId);
  const sections = visibleSections(s.principal);
  const adminLabel = s.principal.activeOrgType === "platform" ? "Admin" : "Team";
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-4 py-3">
          <Link href={homeFor(s.principal.activeOrgType)} className="font-semibold text-blue-800">MSME Syndication</Link>
          <nav className="flex gap-3 text-sm">
            <Link href={homeFor(s.principal.activeOrgType)}>Home</Link>
            {workspaceLinks(s.principal).map((l) => <Link key={l.key} href={l.href}>{l.label}</Link>)}
            {sections.length > 0 && <Link href={sections[0]!.href}>{adminLabel}</Link>}
            <Link href="/security">Security</Link>
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm">
            {s.orgs.length > 1 ? (
              <form action={switchOrg} className="flex items-center gap-1">
                <select name="orgId" defaultValue={s.principal.activeOrgId} className="rounded border border-slate-300 px-2 py-1 text-sm" aria-label="Organisation">
                  {s.orgs.map((o) => <option key={o.orgId} value={o.orgId}>{o.orgName}</option>)}
                </select>
                <button className="rounded border border-slate-300 px-2 py-1">Switch</button>
              </form>
            ) : (
              <span className="text-slate-600">{active?.orgName}</span>
            )}
            <span className="text-slate-500" data-testid="whoami">{s.user.name} · {active?.roles.map((r) => ROLES[r]?.name ?? r).join(", ")}</span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
    </div>
  );
}
