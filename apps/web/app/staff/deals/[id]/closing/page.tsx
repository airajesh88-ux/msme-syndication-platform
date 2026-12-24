import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { closingView, DomainError, STATE_LABELS, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { addConditionAction, closeConditionAction } from "./actions";

export default async function ClosingPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const v = await closingView(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const can = hasPermissionInActiveOrg(s.principal, "deal_room.manage");
  const hidden = <input type="hidden" name="dealId" value={id} />;
  const received = v.receipts.reduce((a, r) => a + r.amountPaise, 0n);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link className="text-blue-700 underline" href={`/staff/deals/${id}`}>Back to {v.deal.code}</Link> · <Link className="text-blue-700 underline" href={`/staff/deals/${id}/room`}>Deal room</Link></p>
        <div className="flex flex-wrap items-center gap-3"><h1>{v.deal.code} · closing and fees</h1><Badge tone="blue">{STATE_LABELS[v.state as DealState] ?? v.state}</Badge></div>
        <Card title="Closing conditions">
          {v.conditions.length === 0 ? <p className="text-sm text-slate-600">No conditions recorded.</p> : (
            <table>
              <thead><tr><th>Condition</th><th>Owner</th><th>Due</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {v.conditions.map(({ c, lender }) => (
                  <tr key={c.id}>
                    <td>{c.title}{lender ? ` (${lender})` : ""}</td><td>{c.ownerParty}</td><td>{c.dueOn ?? "—"}</td>
                    <td>{c.status === "open" ? <Badge tone="amber">Open</Badge> : <Badge tone="green">{c.status === "met" ? "Met" : "Waived"}</Badge>}{c.note ? <div className="text-xs text-slate-500">{c.note}</div> : null}</td>
                    <td>{can && c.status === "open" && (
                      <ActionForm action={closeConditionAction} submit="Save" submitClassName={btnSecondaryCls} className="flex flex-wrap gap-2">
                        {hidden}
                        <input type="hidden" name="conditionId" value={c.id} />
                        <select name="status" className={inputCls} aria-label="Outcome"><option value="met">Met</option><option value="waived">Waived</option></select>
                        <input name="note" placeholder="Evidence or reason" className={`${inputCls} w-48`} />
                      </ActionForm>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {can && ["term_sheet_signed", "closing"].includes(v.state) && (
            <ActionForm action={addConditionAction} submit="Add condition" className="mt-3 grid gap-2 md:grid-cols-4">
              {hidden}
              <Field label="Condition"><input name="title" required minLength={3} className={inputCls} /></Field>
              <Field label="Owner"><select name="ownerParty" className={inputCls}><option value="borrower">Borrower</option><option value="arranger">Arranger</option><option value="lender">Lender</option></select></Field>
              <Field label="Due"><input type="date" name="dueOn" className={inputCls} /></Field>
              <Field label="For one lender only"><select name="lenderOrgId" className={inputCls}><option value="">All lenders</option>{v.allocated.map((a) => <option key={a.c.lenderOrgId} value={a.c.lenderOrgId}>{a.name}</option>)}</select></Field>
            </ActionForm>
          )}
        </Card>
        <Card title="Disbursement confirmations">
          <p className="mb-2 text-sm text-slate-600">Each lender confirms its own disbursement in its portal. The arranger never receives loan money.</p>
          <table>
            <thead><tr><th>Lender</th><th>Allocated</th><th>Confirmed</th></tr></thead>
            <tbody>
              {v.allocated.map((a) => {
                const d = v.confirmed.find((x) => x.lenderId === a.c.lenderId);
                return <tr key={a.c.id}><td>{a.name}</td><td>{fmtPaise(a.c.allocatedPaise)}</td><td>{d ? `${fmtPaise(d.amountPaise)} on ${d.disbursedOn}, ref ${d.reference}` : <Badge tone="amber">Waiting</Badge>}</td></tr>;
              })}
            </tbody>
          </table>
        </Card>
        <Card title="Fee invoice">
          {!v.invoice ? <p className="text-sm text-slate-600">Raised automatically from the signed mandate letter once every lender has confirmed.</p> : (
            <div className="text-sm">
              <p>{v.invoice.invoiceNo}: {fmtPaise(v.invoice.totalPaise)} including GST, due {v.invoice.dueOn}. Received {fmtPaise(received)}. <Badge tone={v.invoice.status === "paid" ? "green" : "amber"}>{v.invoice.status}</Badge></p>
              <pre className="mt-2 whitespace-pre-wrap text-xs">{v.invoice.body}</pre>
              {v.receipts.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs">{v.receipts.map((r) => <li key={r.id}>{fmtPaise(r.amountPaise)} on {r.receivedOn}, ref {r.reference} (recorded {fmtDate(r.recordedAt)})</li>)}</ul>}
            </div>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
