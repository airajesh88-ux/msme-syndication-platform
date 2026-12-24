import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DATA_REQUEST_KINDS, myDataRequests, myGrievances } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { raiseDataRequestAction, raiseGrievanceAction } from "./actions";

export default async function GrievancesPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType === "platform" || !hasPermissionInActiveOrg(s.principal, "grievance.raise")) notFound();
  const [mine, requests] = await Promise.all([myGrievances(s.ctx), myDataRequests(s.ctx)]);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Complaints</h1>
        <Card title="Raise a complaint">
          <p className="mb-2 text-sm text-slate-600">Our compliance team, not your relationship manager, handles complaints. You get a reference straight away and a written resolution.</p>
          <ActionForm action={raiseGrievanceAction} submit="Raise complaint" className="grid gap-2">
            <Field label="About"><select name="category" className={inputCls}><option value="service">Service</option><option value="fees">Fees or invoices</option><option value="data_privacy">Your data and privacy</option><option value="conduct">Conduct of our staff</option><option value="other">Something else</option></select></Field>
            <Field label="What happened"><textarea name="description" required minLength={20} rows={4} className={inputCls} /></Field>
          </ActionForm>
        </Card>
        <Card title="Your complaints">
          {mine.length === 0 ? <p className="text-sm text-slate-600">None.</p> : (
            <table>
              <thead><tr><th>Reference</th><th>Raised</th><th>About</th><th>Status</th></tr></thead>
              <tbody>{mine.map((g) => <tr key={g.id}><td>{g.ref}</td><td>{fmtDate(g.createdAt)}</td><td>{g.category.replace("_", " ")}</td><td><Badge tone={g.status === "resolved" ? "green" : "amber"}>{g.status === "resolved" ? "Resolved" : "Open"}</Badge>{g.resolution ? <div className="text-xs text-slate-600">{g.resolution}</div> : null}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card title="Your personal data">
          <p className="mb-2 text-sm text-slate-600">A promoter, director, guarantor or anyone else whose personal data we hold can ask to see it, correct it, have it erased, or nominate someone to act for them. Some records, such as signed agreements and the audit log, must be kept by law; if so, we say which and why.</p>
          <ActionForm action={raiseDataRequestAction} submit="Send request" className="grid gap-2">
            <Field label="What you want"><select name="kind" className={inputCls}>{Object.entries(DATA_REQUEST_KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>
            <Field label="Whose data, and what to do"><textarea name="details" required minLength={20} rows={3} className={inputCls} /></Field>
          </ActionForm>
          {requests.length > 0 && (
            <table className="mt-3">
              <thead><tr><th>Reference</th><th>Raised</th><th>Request</th><th>Due</th><th>Status</th></tr></thead>
              <tbody>{requests.map((d) => <tr key={d.id}><td>{d.ref}</td><td>{fmtDate(d.createdAt)}</td><td>{DATA_REQUEST_KINDS[d.kind as keyof typeof DATA_REQUEST_KINDS] ?? d.kind}</td><td>{fmtDate(d.dueAt)}</td><td><Badge tone={d.status === "completed" ? "green" : d.status === "refused" ? "slate" : "amber"}>{d.status.replace("_", " ")}</Badge>{d.response ? <div className="text-xs text-slate-600">{d.response}</div> : null}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
