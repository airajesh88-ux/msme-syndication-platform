import Link from "next/link";
import { can } from "@msme/authz";
import { listChangeRequests, systemHealth } from "@msme/core";
import { Badge, Card, fmtDate } from "@/components/ui";
import { redirect, notFound } from "next/navigation";
import { canOpenSection, visibleSections } from "@/lib/admin-sections";
import { requireSession } from "@/lib/session";

export default async function AdminHome() {
  const s = await requireSession();
  if (!canOpenSection(s.principal, "overview")) {
    // Roles with only some sections (for example a credit head's configuration) land on their first one.
    const first = visibleSections(s.principal)[0];
    if (first) redirect(first.href);
    notFound();
  }
  const pending = await listChangeRequests(s.ctx, "pending");
  const health = can(s.principal, "system.health.view") ? await systemHealth(s.ctx) : null;
  const chain = health?.jobs.find((j) => j.name === "audit.verify_chain")?.last;
  return (
    <>
      <h1>Admin and controls console</h1>
      <div className="grid gap-4 md:grid-cols-3">
        <Card title="Waiting for a checker">
          <p className="text-3xl font-semibold">{pending.length}</p>
          <Link href="/admin/approvals" className="text-sm text-blue-700 underline">Open approvals</Link>
        </Card>
        <Card title="Open exceptions">
          <p className="text-3xl font-semibold">{health?.openExceptions.length ?? "—"}</p>
          <Link href="/admin/health" className="text-sm text-blue-700 underline">System health</Link>
        </Card>
        <Card title="Audit chain">
          {chain ? (
            <p className="text-sm">
              Last check {fmtDate(chain.finishedAt ?? chain.startedAt)}:{" "}
              {(chain.detail as { intact?: boolean } | null)?.intact ? <Badge tone="green">Intact</Badge> : <Badge tone="red">Broken</Badge>}
            </p>
          ) : (
            <p className="text-sm text-slate-600">Not checked yet.</p>
          )}
          <Link href="/admin/audit" className="text-sm text-blue-700 underline">Audit log</Link>
        </Card>
      </div>
    </>
  );
}
