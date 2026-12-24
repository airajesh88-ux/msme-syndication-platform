import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { AGENCY_KINDS, agencyInbox, SECURITY_TYPES } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { submitReportAction } from "./actions";

export default async function AgencyPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "agency") notFound();
  const rows = hasPermissionInActiveOrg(s.principal, "agency.task.work") ? await agencyInbox(s.ctx) : [];
  const open = rows.filter((r) => ["assigned", "returned"].includes(r.a.status));
  const closed = rows.filter((r) => !["assigned", "returned"].includes(r.a.status));
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Agency workspace</h1>
        <p className="text-sm text-slate-600">You see only the work the arranger has given your firm.</p>
        {open.length === 0 && <Card><p className="text-sm text-slate-600">No open work.</p></Card>}
        {open.map(({ a, dealCode, dealName, collateral }) => (
          <Card key={a.id} title={`${AGENCY_KINDS[a.kind as keyof typeof AGENCY_KINDS]} · ${dealCode}`}>
            <p className="text-sm">{dealName} · due {fmtDate(a.dueAt)} {a.status === "returned" && <Badge tone="red">sent back: {a.decisionNote}</Badge>}</p>
            <p className="mt-1 text-sm">Instructions: {a.instructions}</p>
            {collateral && <p className="mt-1 text-sm">Asset: {SECURITY_TYPES[collateral.securityType as keyof typeof SECURITY_TYPES]} · {collateral.description} · owner {collateral.ownerName}{collateral.location ? ` · ${collateral.location}` : ""} · declared value {fmtPaise(collateral.marketValuePaise)}</p>}
            <ActionForm action={submitReportAction} submit="Submit report" className="mt-3 grid gap-2 md:grid-cols-2">
              <input type="hidden" name="assignmentId" value={a.id} />
              <Field label="Report file (PDF)"><input type="file" name="file" required accept=".pdf,.png,.jpg,.jpeg" className={inputCls} /></Field>
              {a.kind === "valuation" && <Field label="Market value you arrived at (₹)"><input name="valuationRupees" required inputMode="decimal" className={inputCls} /></Field>}
              {a.kind === "legal_title" && <Field label="Is the title clear?"><select name="titleClear" className={inputCls}><option value="yes">Yes</option><option value="no">No, see remarks</option></select></Field>}
              <Field label="Summary of findings"><textarea name="remarks" required minLength={5} rows={3} className={inputCls} /></Field>
            </ActionForm>
          </Card>
        ))}
        {closed.length > 0 && (
          <Card title="Submitted">
            <ul className="text-sm">{closed.map(({ a, dealCode }) => <li key={a.id}>{AGENCY_KINDS[a.kind as keyof typeof AGENCY_KINDS]} · {dealCode} · <Badge tone={a.status === "accepted" ? "green" : "blue"}>{a.status}</Badge> · {fmtDate(a.submittedAt)}</li>)}</ul>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
