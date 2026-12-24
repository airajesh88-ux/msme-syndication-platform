import { notFound, redirect } from "next/navigation";
import { hasPermissionInActiveOrg, ROLES } from "@msme/authz";
import { DomainError, STATE_LABELS, viewAsSnapshot, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, btnSecondaryCls, Card, fmtDate } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { endViewAsAction } from "../actions";

export default async function ViewAsPage({ params }: { params: Promise<{ grantId: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "view_as.start")) notFound();
  const { grantId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(grantId)) notFound();
  const v = await viewAsSnapshot(s.ctx, grantId).catch((e) => {
    if (e instanceof DomainError && e.code === "EXPIRED") redirect("/staff/support");
    throw e;
  });
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Read-only view: {v.user?.name}</h1>
        <Alert tone="warn">Read only, until {fmtDate(v.grant.expiresAt)} {new Date(v.grant.expiresAt).toISOString().slice(11, 16)} UTC. Reason: {v.grant.reason}. The person has been told.</Alert>
        <ActionForm action={endViewAsAction} submit="End the view" submitClassName={btnSecondaryCls}><input type="hidden" name="grantId" value={v.grant.id} /></ActionForm>
        <Card title="Account">
          <p className="text-sm">{v.user?.email} · second factor {v.user?.twoFactorEnabled ? "on" : "off"}{v.user?.lockedUntil && new Date(v.user.lockedUntil) > new Date() ? " · locked after wrong passwords" : ""}</p>
          <ul className="mt-1 list-disc pl-5 text-sm">{v.memberships.map((m, i) => <li key={i}>{ROLES[m.roleKey as keyof typeof ROLES]?.name ?? m.roleKey} at {m.orgName}</li>)}</ul>
        </Card>
        <Card title="Open tasks for their organisation">
          {v.tasks.length === 0 ? <p className="text-sm text-slate-600">None.</p> : <ul className="list-disc pl-5 text-sm">{v.tasks.map((t, i) => <li key={i}>{t.title}{t.dealRef ? ` (${t.dealRef})` : ""}, due {fmtDate(t.dueAt)}</li>)}</ul>}
        </Card>
        {v.deals.length > 0 && (
          <Card title="Their applications">
            <ul className="list-disc pl-5 text-sm">{v.deals.map((d) => <li key={d.code}>{d.code} {d.name}: {STATE_LABELS[d.state as DealState] ?? d.state}</li>)}</ul>
          </Card>
        )}
        {(v.complaints.length > 0 || v.dataRequests.length > 0) && (
          <Card title="Complaints and data requests">
            <ul className="list-disc pl-5 text-sm">{v.complaints.map((c) => <li key={c.ref}>{c.ref}: {c.status}, due {fmtDate(c.dueAt)}</li>)}{v.dataRequests.map((d) => <li key={d.ref}>{d.ref}: {d.kind}, {d.status}</li>)}</ul>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
