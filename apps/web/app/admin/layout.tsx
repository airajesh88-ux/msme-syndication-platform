import Link from "next/link";
import { notFound } from "next/navigation";
import { adminIpAllowed, isFlagEnabled } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Alert } from "@/components/ui";
import { visibleSections } from "@/lib/admin-sections";
import { requireSession } from "@/lib/session";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  const sections = visibleSections(s.principal);
  if (sections.length === 0) notFound();
  if ((await isFlagEnabled("admin.ip_allowlist")) && !(await adminIpAllowed(s.ctx.meta.ip ?? null))) {
    return (
      <AppShell s={s}>
        <Alert tone="error">The admin console is limited to approved networks, and your address is not on the list.</Alert>
      </AppShell>
    );
  }
  return (
    <AppShell s={s}>
      <div className="grid gap-6 md:grid-cols-[13rem_1fr]">
        <nav className="space-y-1 text-sm">
          {sections.map(({ href, label }) => (
            <Link key={href} href={href} className="block rounded px-2 py-1.5 hover:bg-slate-200">{label}</Link>
          ))}
        </nav>
        <div className="min-w-0 space-y-4">{children}</div>
      </div>
    </AppShell>
  );
}
