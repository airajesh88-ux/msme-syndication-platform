import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { financeView } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnDangerCls, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { accountAction, approveAction, callbackAction, exportAction, payeeAction, payoutAction, receiptAction, reconcileAction, rejectAction, resolveAction } from "./actions";

export default async function FinancePage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "invoice.manage")) notFound();
  const f = await financeView(s.ctx);
  const has = (p: Parameters<typeof hasPermissionInActiveOrg>[1]) => hasPermissionInActiveOrg(s.principal, p);
  const receivedFor = (id: string) => f.receipts.filter((r) => r.invoiceId === id).reduce((a, r) => a + r.amountPaise, 0n);
  const approved = f.payouts.filter((p) => p.p.status === "approved").length;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Finance</h1>
        <p className="text-sm text-slate-600">Fee invoices are raised automatically when every lender confirms its disbursement. Payouts need a maker and different checkers with step-up; nobody who added a payee&apos;s bank account can approve a payout to it. The bank file is exported here; there is no direct bank connection in the proof of concept.</p>

        <Card title="Invoices">
          {f.invoices.length === 0 ? <p className="text-sm text-slate-600">No invoices yet.</p> : (
            <table>
              <thead><tr><th>Invoice</th><th>Deal</th><th>Borrower</th><th>Total</th><th>Received</th><th>Due</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {f.invoices.map(({ i, code, borrower }) => (
                  <tr key={i.id}>
                    <td>{i.invoiceNo}</td><td>{code}</td><td>{borrower}</td><td>{fmtPaise(i.totalPaise)}</td><td>{fmtPaise(receivedFor(i.id))}</td><td>{i.dueOn}</td>
                    <td><Badge tone={i.status === "paid" ? "green" : "amber"}>{i.status}</Badge></td>
                    <td>{i.status === "issued" && (
                      <ActionForm action={receiptAction} submit="Record receipt" submitClassName={btnSecondaryCls} className="flex flex-wrap gap-1">
                        <input type="hidden" name="invoiceId" value={i.id} />
                        <input name="amountRupees" placeholder="₹" required className={`${inputCls} w-28`} aria-label="Amount received" />
                        <input type="date" name="receivedOn" required className={`${inputCls} w-36`} aria-label="Received on" />
                        <input name="reference" placeholder="Bank reference" required className={`${inputCls} w-32`} aria-label="Bank reference" />
                      </ActionForm>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Payees and bank accounts">
          <ul className="space-y-3 text-sm">
            {f.payees.map((p) => (
              <li key={p.id} className="rounded border border-slate-200 p-2">
                <p className="font-medium">{p.name}</p>
                <ul className="mt-1 space-y-1">
                  {f.accounts.filter((a) => a.payeeId === p.id).map((a) => (
                    <li key={a.id}>
                      ••••{a.last4} · {a.ifsc} · {a.holderName} · penny drop {a.pennyName ?? "—"} ({a.nameMatchPct ?? 0}%) · <Badge tone={a.status === "active" ? "green" : a.status === "name_mismatch" ? "red" : "amber"}>{a.status.replace("_", " ")}</Badge>
                      {a.callbackNote && <span className="text-xs text-slate-500"> Call-back: {a.callbackNote}</span>}
                      {has("bank_account.change") && a.status === "penny_verified" && a.addedBy !== s.principal.userId && (
                        <ActionForm action={callbackAction} submit="Record call-back" submitClassName={btnSecondaryCls} className="mt-1 flex gap-2">
                          <input type="hidden" name="bankAccountId" value={a.id} />
                          <input name="note" required minLength={10} placeholder="Who you called, on which number" className={`${inputCls} w-72`} />
                        </ActionForm>
                      )}
                      {a.status === "penny_verified" && a.addedBy === s.principal.userId && <span className="text-xs text-slate-500"> A colleague must record the call-back.</span>}
                    </li>
                  ))}
                </ul>
                {has("bank_account.change") && (
                  <details className="mt-1"><summary className="cursor-pointer text-xs">Add a bank account</summary>
                    <ActionForm action={accountAction} submit="Add and run penny drop" className="mt-1 grid gap-2 md:grid-cols-3">
                      <input type="hidden" name="payeeId" value={p.id} />
                      <Field label="Account holder"><input name="holderName" required defaultValue={p.name} className={inputCls} /></Field>
                      <Field label="Account number"><input name="accountNumber" required inputMode="numeric" className={inputCls} /></Field>
                      <Field label="IFSC"><input name="ifsc" required className={inputCls} /></Field>
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
          {has("bank_account.change") && (
            <ActionForm action={payeeAction} submit="Add payee" className="mt-3 flex flex-wrap items-end gap-2">
              <Field label="Referral partner"><select name="orgId" className={inputCls}><option value="">Not a partner</option>{f.partners.filter((x) => !f.payees.some((p) => p.orgId === x.orgId)).map((x) => <option key={x.orgId} value={x.orgId}>{x.name}</option>)}</select></Field>
              <Field label="Payee name"><input name="name" required minLength={3} className={inputCls} /></Field>
            </ActionForm>
          )}
        </Card>

        <Card title="Referral payouts">
          {f.candidates.length > 0 && (
            <div className="mb-3">
              <p className="text-sm font-medium">Due (deal fully disbursed, partner agreement accepted)</p>
              <ul className="text-sm">{f.candidates.map((c) => (
                <li key={c.dealId} className="flex flex-wrap items-center gap-2">
                  {c.dealCode} · {c.partnerName} · fee {c.feeBps / 100}% = {fmtPaise(c.grossPaise)}, tax deducted {fmtPaise(c.tdsPaise)}, net {fmtPaise(c.netPaise)}
                  {has("payout.create") && <ActionForm action={payoutAction} submit="Create payout" submitClassName={btnSecondaryCls}><input type="hidden" name="dealId" value={c.dealId} /></ActionForm>}
                </li>
              ))}</ul>
            </div>
          )}
          {f.payouts.length === 0 ? <p className="text-sm text-slate-600">No payouts yet.</p> : (
            <table>
              <thead><tr><th>Payee</th><th>Deal</th><th>Gross</th><th>Tax</th><th>Net</th><th>Approvals</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {f.payouts.map(({ p, payee, code }) => (
                  <tr key={p.id}>
                    <td>{payee}</td><td>{code ?? "—"}</td><td>{fmtPaise(p.grossPaise)}</td><td>{fmtPaise(p.tdsPaise)}</td><td>{fmtPaise(p.netPaise)}</td>
                    <td>{(p.approvals as unknown[]).length} of {p.approvalsNeeded}</td><td>{p.status.replace("_", " ")}{p.rejectReason ? `: ${p.rejectReason}` : ""}</td>
                    <td>{has("payout.approve") && p.status === "pending_approval" && (
                      <div className="flex flex-wrap gap-1">
                        <ActionForm action={approveAction} submit="Approve"><input type="hidden" name="payoutId" value={p.id} /></ActionForm>
                        <ActionForm action={rejectAction} submit="Reject" submitClassName={btnDangerCls} className="flex gap-1"><input type="hidden" name="payoutId" value={p.id} /><input name="reason" required minLength={5} placeholder="Why" className={`${inputCls} w-28`} /></ActionForm>
                      </div>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {has("payout.approve") && approved > 0 && <div className="mt-3"><ActionForm action={exportAction} submit={`Export ${approved} approved payout(s) to a bank file`}>{null}</ActionForm></div>}
          {f.batches.length > 0 && <ul className="mt-3 list-disc pl-5 text-sm">{f.batches.map((b) => <li key={b.id}><a className="text-blue-700 underline" href={`/api/finance/batches/${b.id}`}>{b.filename}</a>: {b.count} payout(s), {fmtPaise(b.totalPaise)}, {fmtDate(b.exportedAt)}</li>)}</ul>}
        </Card>

        <Card title="Reconciliation">
          <p className="text-sm text-slate-600">Disbursements against invoices against receipts, and referral payouts against disbursed deals and tax deducted. Runs with the daily jobs. {f.lastRun ? `Last run ${fmtDate(f.lastRun.ranAt)}.` : ""}</p>
          {has("recon.run") && <div className="mt-2"><ActionForm action={reconcileAction} submit="Run now" submitClassName={btnSecondaryCls}>{null}</ActionForm></div>}
          {f.breaks.length === 0 ? <p className="mt-2 text-sm">No open breaks.</p> : (
            <table className="mt-2">
              <thead><tr><th>Deal</th><th>Break</th><th>Found</th><th></th></tr></thead>
              <tbody>{f.breaks.map(({ b, code }) => (
                <tr key={b.id}>
                  <td>{code ?? "—"}</td><td>{b.code.toLowerCase().replace(/_/g, " ")}</td><td>{fmtDate(b.createdAt)}</td>
                  <td>{has("recon.run") && <ActionForm action={resolveAction} submit="Resolve" submitClassName={btnSecondaryCls} className="flex gap-1"><input type="hidden" name="breakId" value={b.id} /><input name="note" required minLength={10} placeholder="How it was resolved" className={`${inputCls} w-56`} /></ActionForm>}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
