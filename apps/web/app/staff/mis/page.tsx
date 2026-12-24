import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { misView, STATE_LABELS, type DealState } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Card, fmtPaise } from "@/components/ui";
import { requireSession } from "@/lib/session";

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

export default async function MisPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "mis.view")) notFound();
  const m = await misView(s.ctx);
  const r = m.reached;
  const stat = (label: string, value: string) => <div className="rounded border border-slate-200 p-3"><div className="text-xs text-slate-500">{label}</div><div className="text-lg font-semibold">{value}</div></div>;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Management information</h1>
        <div className="grid gap-3 md:grid-cols-4">
          {stat("Live portfolio", `${m.portfolio.live} deals, ${fmtPaise(BigInt(m.portfolio.amount_paise))}`)}
          {stat("Fees invoiced", fmtPaise(BigInt(m.fees.invoiced)))}
          {stat("Fees received", fmtPaise(BigInt(m.fees.received)))}
          {stat("Fees overdue", fmtPaise(BigInt(m.fees.overdue)))}
        </div>
        <Card title="Pipeline by stage">
          <table>
            <thead><tr><th>Stage</th><th>Deals</th><th>Amount</th></tr></thead>
            <tbody>{m.pipeline.sort((a, b) => b.deals - a.deals).map((p) => <tr key={p.state}><td>{STATE_LABELS[p.state as DealState] ?? p.state}</td><td>{p.deals}</td><td>{fmtPaise(BigInt(p.amount_paise))}</td></tr>)}</tbody>
          </table>
        </Card>
        <Card title="Conversion">
          <table>
            <tbody>
              <tr><td>Leads converted to deals</td><td>{m.leads.converted} of {m.leads.total}</td><td>{pct(m.leads.converted, m.leads.total)}</td></tr>
              <tr><td>Deals that reached Mandated</td><td>{r.mandated ?? 0} of {m.deals}</td><td>{pct(r.mandated ?? 0, m.deals)}</td></tr>
              <tr><td>Mandated deals approved by credit</td><td>{r.approved ?? 0} of {r.mandated ?? 0}</td><td>{pct(r.approved ?? 0, r.mandated ?? 0)}</td></tr>
              <tr><td>Approved deals disbursed</td><td>{r.disbursed ?? 0} of {r.approved ?? 0}</td><td>{pct(r.disbursed ?? 0, r.approved ?? 0)}</td></tr>
              <tr><td>Deals declined</td><td>{r.declined ?? 0}</td><td></td></tr>
            </tbody>
          </table>
        </Card>
        <Card title="Average time in each stage">
          {m.timeInStage.length === 0 ? <p className="text-sm text-slate-600">No completed stages yet.</p> : (
            <table>
              <thead><tr><th>Stage</th><th>Average days</th><th>Deals that left it</th></tr></thead>
              <tbody>{m.timeInStage.sort((a, b) => b.days - a.days).map((t) => <tr key={t.stage}><td>{STATE_LABELS[t.stage as DealState] ?? t.stage}</td><td>{t.days}</td><td>{t.moves}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card title="Portfolio quality">
          <p className="text-sm">{m.portfolio.watchlist} on the watchlist, {m.portfolio.breaches} open covenant breach alert(s), {m.portfolio.overdue} overdue quarterly submission(s). Key risk indicators are in the <Link className="text-blue-700 underline" href="/admin/controls">controls hub</Link>.</p>
        </Card>
      </div>
    </AppShell>
  );
}
