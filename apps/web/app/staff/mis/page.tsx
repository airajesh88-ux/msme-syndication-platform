import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { LOST_REASONS, misView, STATE_LABELS, type DealState } from "@msme/core";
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
        <Card title={`Expected fees from the open pipeline: ${fmtPaise(m.forecast.totalExpectedFeePaise)}`}>
          <p className="mb-2 text-sm text-slate-600">Deal amount × {m.forecast.feeBps} basis points arrangement fee × the chance a deal at that stage is disbursed. The chances are placeholders in configuration until set from your own history.</p>
          <table data-testid="fee-forecast">
            <thead><tr><th>Stage</th><th>Deals</th><th>Amount</th><th>Chance</th><th>Expected fee</th></tr></thead>
            <tbody>{m.forecast.byStage.map((f) => <tr key={f.state}><td>{STATE_LABELS[f.state as DealState] ?? f.state}</td><td>{f.deals}</td><td>{fmtPaise(f.amountPaise)}</td><td>{f.likelihoodPct}%</td><td>{fmtPaise(f.expectedFeePaise)}</td></tr>)}</tbody>
          </table>
        </Card>
        <Card title="By channel">
          <table>
            <thead><tr><th>Channel</th><th>Leads</th><th>Converted</th><th>Fees invoiced</th></tr></thead>
            <tbody>{m.byChannel.map((c) => <tr key={c.channel}><td>{c.channel}</td><td>{c.leads}</td><td>{c.converted} ({c.conversionPct}%)</td><td>{fmtPaise(c.feesPaise)}</td></tr>)}</tbody>
          </table>
        </Card>
        <Card title="Why leads were lost">
          {m.lostReasons.length === 0 ? <p className="text-sm text-slate-600">No lost leads.</p> : (
            <table>
              <thead><tr><th>Reason</th><th>Leads</th></tr></thead>
              <tbody>{m.lostReasons.map((l) => <tr key={l.category}><td>{LOST_REASONS[l.category as keyof typeof LOST_REASONS] ?? l.category}</td><td>{l.leads}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card title="By relationship manager">
          <table>
            <thead><tr><th>Relationship manager</th><th>Deals</th><th>Open pipeline</th><th>Approved</th><th>Disbursed</th><th>Fees invoiced</th></tr></thead>
            <tbody>{m.byRm.map((r2) => <tr key={r2.rm}><td>{r2.rm}</td><td>{r2.deals}</td><td>{fmtPaise(r2.pipelinePaise)}</td><td>{r2.approved}</td><td>{r2.disbursed}</td><td>{fmtPaise(r2.feesPaise)}</td></tr>)}</tbody>
          </table>
        </Card>
        <Card title="Dependence on each lender">
          {m.byLender.length === 0 ? <p className="text-sm text-slate-600">No disbursements yet.</p> : (
            <table>
              <thead><tr><th>Lender</th><th>Deals</th><th>Placed</th><th>Share of placement</th><th>Share of fees</th></tr></thead>
              <tbody>{m.byLender.map((l) => <tr key={l.lender}><td>{l.lender}</td><td>{l.deals}</td><td>{fmtPaise(l.placedPaise)}</td><td>{l.sharePct}%</td><td>{fmtPaise(l.feeSharePaise)}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card title="Board pack">
          <p className="text-sm">A dated summary of the pipeline, forecast, fees, lender concentration, channels, risk indicators, exceptions and incidents. <a className="text-blue-700 underline" href="/api/mis/board-pack">Download the board pack</a> (Markdown). Each download is recorded.</p>
        </Card>
        <Card title="Portfolio quality">
          <p className="text-sm">{m.portfolio.watchlist} on the watchlist, {m.portfolio.breaches} open covenant breach alert(s), {m.portfolio.overdue} overdue quarterly submission(s). Key risk indicators are in the <Link className="text-blue-700 underline" href="/admin/controls">controls hub</Link>.</p>
        </Card>
      </div>
    </AppShell>
  );
}
