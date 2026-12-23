import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { ALL_DEAL_STATES, LOAN_TYPES, listBorrowerOrgs, listDeals, runIfStale, STATE_LABELS, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { createDealAction } from "./actions";
import { stateTone } from "./state-tone";

export default async function DealsPage({ searchParams }: { searchParams: Promise<{ state?: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { state } = await searchParams;
  await runIfStale("workflow.sla_check", 15);
  const canCreate = hasPermissionInActiveOrg(s.principal, "deal.create");
  const [rows, borrowers] = await Promise.all([listDeals(s.ctx, { state }), canCreate ? listBorrowerOrgs(s.ctx) : Promise.resolve([])]);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Deals</h1>
        <p className="text-sm text-slate-600">Synthetic deals only. Each stage creates its tasks, and a deal moves on when the stage's required tasks are done.</p>
        <form className="flex flex-wrap items-end gap-2" method="get">
          <Field label="Stage">
            <select name="state" defaultValue={state ?? ""} className={inputCls}>
              <option value="">All stages</option>
              {ALL_DEAL_STATES.map((st) => <option key={st} value={st}>{STATE_LABELS[st]}</option>)}
            </select>
          </Field>
          <button className="rounded-md border border-slate-300 px-3 py-2 text-sm">Show</button>
        </form>
        <Card>
          {rows.length === 0 ? (
            <p className="text-sm text-slate-600">No deals {state ? "at this stage" : "yet"}.</p>
          ) : (
            <table>
              <thead><tr><th>Deal</th><th>Borrower</th><th>Amount</th><th>Stage</th><th>Open tasks</th><th>Owner</th></tr></thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id}>
                    <td><Link className="text-blue-700 underline" href={`/staff/deals/${d.id}`}>{d.code}</Link><div className="text-xs text-slate-500">{d.name} · {d.loanType}</div></td>
                    <td>{d.borrower}</td>
                    <td>{fmtPaise(d.amountPaise)}</td>
                    <td><Badge tone={stateTone(d.state)}>{STATE_LABELS[d.state as DealState] ?? d.state}</Badge><div className="text-xs text-slate-500">since {fmtDate(d.stateEnteredAt)}</div></td>
                    <td>{d.openTasks}{d.overdueTasks > 0 && <> · <Badge tone="red">{d.overdueTasks} overdue</Badge></>}</td>
                    <td>{d.owner}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {canCreate && (
          <Card title="New deal">
            <ActionForm action={createDealAction} submit="Create deal" className="grid gap-3 md:grid-cols-2">
              <Field label="Deal name"><input name="name" required minLength={3} className={inputCls} placeholder="Capacity expansion 2027" /></Field>
              <Field label="Borrower">
                <select name="borrowerOrgId" required className={inputCls}>
                  {borrowers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
              <Field label="Amount (₹, whole rupees)" hint="For example 25000000 for ₹2.5 crore"><input name="amountRupees" required inputMode="numeric" pattern="[0-9]+" className={inputCls} /></Field>
              <Field label="Loan type">
                <select name="loanType" className={inputCls}>{LOAN_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
              </Field>
            </ActionForm>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
