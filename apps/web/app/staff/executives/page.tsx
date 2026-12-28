import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { cLevelOverview } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { proposeExecutiveAction } from "./actions";

export default async function ExecutivesPage() {
  const s = await requireSession();
  const p = s.principal;
  if (p.activeOrgType !== "platform" || !(hasPermissionInActiveOrg(p, "executive.appoint") || hasPermissionInActiveOrg(p, "user.view"))) notFound();
  const o = await cLevelOverview(s.ctx);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>C-level accounts</h1>
        <p className="text-sm text-slate-600">
          A C-level executive (for example the CEO, COO or CFO) can approve a borrower or lender sign-up alone, with no second check. Each such approval needs a fresh second factor, is
          written to the audit log as a sole approval with its reason, and is sent to risk and compliance at once. Because the role is this strong, giving it always takes two people: one
          proposes it here and a different person approves it under Admin, Approvals.
        </p>
        <Card title={`C-level executives (${o.holders.length})`}>
          {o.holders.length === 0 ? <p className="text-sm text-slate-600">Nobody holds the role yet.</p> : (
            <table>
              <thead><tr><th>Name</th><th>Email</th><th>Account</th><th>Since</th></tr></thead>
              <tbody>{o.holders.map((h) => <tr key={h.membershipId}><td>{h.name}</td><td>{h.email}</td><td>{h.userStatus === "active" ? "Active" : "Deactivated"}</td><td>{fmtDate(h.since)}</td></tr>)}</tbody>
            </table>
          )}
          <p className="mt-2 text-xs text-slate-500">To remove the role, use Admin, Users. Removing access applies at once.</p>
        </Card>
        {(o.pending.length > 0 || o.openInvites.length > 0) && (
          <Card title="Waiting">
            <ul className="space-y-1 text-sm">
              {o.pending.map((c) => <li key={c.id}>Waiting for a second person&apos;s approval: {c.summary} (proposed {fmtDate(c.createdAt)})</li>)}
              {o.openInvites.map((i) => <li key={i.id}>Invited, not joined yet: {i.name} ({i.email}), link expires {fmtDate(i.expiresAt)}</li>)}
            </ul>
          </Card>
        )}
        {o.canPropose ? (
          <Card title="Propose a C-level account">
            {o.bootstrap && <Alert tone="info">Nobody holds the C-level role yet, so a platform admin may propose the first one. After that, only a C-level executive can propose more.</Alert>}
            <ActionForm action={proposeExecutiveAction} submit="Send for approval" className="mt-3 grid gap-3 md:grid-cols-2">
              <Field label="Full name"><input name="name" required minLength={2} className={inputCls} /></Field>
              <Field label="Work email" hint="If they already have an account here, they get the role on it; otherwise they are invited"><input name="email" type="email" required className={inputCls} /></Field>
              <Field label="Title"><input name="title" required minLength={2} placeholder="CEO, COO or CFO" className={inputCls} /></Field>
              <Field label="Why"><input name="reason" required minLength={5} placeholder="For example: board resolution of 28 December" className={inputCls} /></Field>
            </ActionForm>
            <p className="mt-2 text-xs text-slate-500">You cannot propose yourself. The person who approves it must be someone else with the role-approval permission (a platform admin or risk and compliance), and confirms with their second factor.</p>
          </Card>
        ) : (
          <Alert tone="info">{o.bootstrap ? "A platform admin can propose the first C-level account." : "Only a C-level executive can propose another C-level account."}</Alert>
        )}
      </div>
    </AppShell>
  );
}
