import { notFound } from "next/navigation";
import { borrowerFinance } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, fmtPaise } from "@/components/ui";
import { requireSession } from "@/lib/session";

export default async function BorrowerInvoicesPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower") notFound();
  const f = await borrowerFinance(s.ctx);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Closing and invoices</h1>
        <Card title="Closing conditions">
          {f.conditions.length === 0 ? <p className="text-sm text-slate-600">None yet.</p> : (
            <table>
              <thead><tr><th>Deal</th><th>Condition</th><th>Who</th><th>Due</th><th>Status</th></tr></thead>
              <tbody>{f.conditions.map((c) => <tr key={c.id}><td>{c.dealCode}</td><td>{c.title}</td><td>{c.ownerParty === "borrower" ? "You" : c.ownerParty === "lender" ? "Lender" : "Arranger"}</td><td>{c.dueOn ?? "—"}</td><td><Badge tone={c.status === "open" ? "amber" : "green"}>{c.status}</Badge></td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card title="Invoices">
          {f.invoices.length === 0 ? <p className="text-sm text-slate-600">No invoices. The arrangement fee is invoiced only once your loan is fully disbursed.</p> : f.invoices.map((i) => (
            <div key={i.id} className="mb-3 rounded border border-slate-200 p-3 text-sm">
              <p className="font-medium">{i.invoiceNo}: {fmtPaise(i.totalPaise)} including GST, due {i.dueOn} <Badge tone={i.status === "paid" ? "green" : "amber"}>{i.status}</Badge></p>
              <pre className="mt-1 whitespace-pre-wrap text-xs">{i.body}</pre>
            </div>
          ))}
        </Card>
      </div>
    </AppShell>
  );
}
