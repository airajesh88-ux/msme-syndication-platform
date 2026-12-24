import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { dealWaivers, DomainError, METRIC_LABELS, monitoringView, STATE_LABELS, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { addCovenantAction, closeAlertAction, prepareReportAction, releaseReportAction, standardCovenantsAction, waiverAction, watchlistAction } from "./actions";

export default async function MonitoringPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const v = await monitoringView(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const manage = hasPermissionInActiveOrg(s.principal, "monitoring.manage");
  const waivers = await dealWaivers(s.ctx, id);
  const prepare = hasPermissionInActiveOrg(s.principal, "report.prepare");
  const release = hasPermissionInActiveOrg(s.principal, "report.release");
  const hidden = <input type="hidden" name="dealId" value={id} />;
  const covName = (cid: string) => {
    const c = v.covenants.find((x) => x.id === cid);
    return c ? `${METRIC_LABELS[c.metric]} ${c.operator === "min" ? "at least" : "at most"} ${c.threshold}` : "";
  };
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link className="text-blue-700 underline" href={`/staff/deals/${id}`}>Back to {v.deal.code}</Link></p>
        <div className="flex flex-wrap items-center gap-3">
          <h1>{v.deal.code} · monitoring</h1>
          <Badge tone="blue">{STATE_LABELS[v.state as DealState] ?? v.state}</Badge>
          {v.watchlist && <Badge tone="red">On watchlist</Badge>}
        </div>
        <Card title="Covenants">
          {v.covenants.length === 0 ? <p className="text-sm text-slate-600">No covenants yet.</p> : (
            <ul className="list-disc pl-5 text-sm">{v.covenants.map((c) => <li key={c.id}>{covName(c.id)}</li>)}</ul>
          )}
          {manage && (
            <div className="mt-3 flex flex-wrap items-end gap-4">
              <ActionForm action={standardCovenantsAction} submit="Add standard covenants" submitClassName={btnSecondaryCls}>{hidden}</ActionForm>
              <ActionForm action={addCovenantAction} submit="Add covenant" className="flex flex-wrap items-end gap-2">
                {hidden}
                <Field label="Metric"><select name="metric" className={inputCls}>{Object.entries(METRIC_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                <Field label="Rule"><select name="operator" className={inputCls}><option value="min">At least</option><option value="max">At most</option></select></Field>
                <Field label="Threshold"><input name="threshold" required inputMode="decimal" className={`${inputCls} w-24`} /></Field>
              </ActionForm>
            </div>
          )}
        </Card>
        <Card title="Alerts">
          {v.alerts.length === 0 ? <p className="text-sm text-slate-600">No alerts.</p> : (
            <table>
              <thead><tr><th>Raised</th><th>Alert</th><th>Status</th><th></th></tr></thead>
              <tbody>{v.alerts.map((a) => (
                <tr key={a.id}>
                  <td>{fmtDate(a.raisedAt)}</td><td>{a.title}</td>
                  <td>{a.status === "open" ? <Badge tone={a.severity === "high" ? "red" : "amber"}>Open</Badge> : <><Badge tone="green">Closed</Badge><div className="text-xs text-slate-500">{a.closedNote}</div></>}</td>
                  <td>{manage && a.status === "open" && (
                    <div className="space-y-1">
                      <ActionForm action={closeAlertAction} submit="Close" submitClassName={btnSecondaryCls} className="flex gap-2">
                        {hidden}<input type="hidden" name="alertId" value={a.id} />
                        <input name="note" required minLength={10} placeholder="What was done" aria-label="What was done" className={`${inputCls} w-56`} />
                      </ActionForm>
                      {a.kind === "covenant_breach" && !waivers.some((w) => w.alertId === a.id && w.status === "awaiting_lenders") && (
                        <ActionForm action={waiverAction} submit="Ask lenders to waive" submitClassName={btnSecondaryCls} className="flex gap-2">
                          {hidden}<input type="hidden" name="alertId" value={a.id} />
                          <input name="reason" required minLength={30} placeholder="Why a waiver is proposed" aria-label="Why a waiver is proposed" className={`${inputCls} w-56`} />
                        </ActionForm>
                      )}
                    </div>
                  )}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Card>
        {waivers.length > 0 && (
          <Card title="Waiver requests">
            <ul className="space-y-2 text-sm" data-testid="waivers">
              {waivers.map((w) => (
                <li key={w.id} className="rounded border border-slate-200 p-2">
                  <div className="flex flex-wrap items-center gap-2"><Badge tone={w.status === "approved" ? "green" : w.status === "refused" ? "red" : "amber"}>{w.status.replace("_", " ")}</Badge><span className="text-slate-500">{fmtDate(w.requestedAt)}</span></div>
                  <div className="text-xs text-slate-600">{w.reason}</div>
                  <ul className="mt-1 text-xs">{w.answers.map((a, i) => <li key={i}>{a.lender}: {a.decision}{a.note ? ` (${a.note})` : ""}</li>)}</ul>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <Card title="Watchlist">
          <p className="text-sm">{v.watchlist ? `On the watchlist since ${fmtDate(v.watchlist.addedAt)}: ${v.watchlist.reason}. Review due ${v.watchlist.reviewDue}.` : "Not on the watchlist."}</p>
          {manage && (
            <ActionForm action={watchlistAction} submit={v.watchlist ? "Remove from watchlist" : "Add to watchlist"} submitClassName={btnSecondaryCls} className="mt-2 flex gap-2">
              {hidden}<input type="hidden" name="on" value={v.watchlist ? "0" : "1"} />
              <input name="note" required minLength={10} placeholder="Reason" aria-label="Watchlist reason" className={`${inputCls} w-72`} />
            </ActionForm>
          )}
        </Card>
        <Card title="Borrower submissions and covenant results">
          {v.submissions.length === 0 ? <p className="text-sm text-slate-600">The borrower has not submitted any quarterly figures yet.</p> : v.submissions.map((sub) => (
            <div key={sub.id} className="mb-3 rounded border border-slate-200 p-3 text-sm">
              <p className="font-medium">{sub.period}, submitted {fmtDate(sub.submittedAt)}</p>
              <p className="text-xs text-slate-600">{Object.entries(sub.figures as Record<string, string>).map(([k, val]) => `${k.replace(/_/g, " ")} ₹${val}`).join(" · ")}</p>
              <ul className="mt-1 list-disc pl-5">{v.tests.filter((t) => t.period === sub.period).map((t) => <li key={t.id}>{covName(t.covenantId)}: {t.value ?? "no data"} <Badge tone={t.result === "pass" ? "green" : t.result === "breach" ? "red" : "slate"}>{t.result.replace("_", " ")}</Badge></li>)}</ul>
            </div>
          ))}
        </Card>
        <Card title="Lender reports">
          <p className="mb-2 text-sm text-slate-600">The portfolio team prepares a report for each quarter; a different person releases it to the lenders that funded the deal.</p>
          {v.reports.length > 0 && (
            <table>
              <thead><tr><th>Period</th><th>Prepared by</th><th>Status</th><th></th></tr></thead>
              <tbody>{v.reports.map(({ r, preparer }) => (
                <tr key={r.id}>
                  <td>{r.period}</td><td>{preparer}</td>
                  <td><Badge tone={r.status === "released" ? "green" : "amber"}>{r.status === "released" ? "Released" : "Draft"}</Badge></td>
                  <td>{release && r.status === "draft" && <ActionForm action={releaseReportAction} submit="Release to lenders">{hidden}<input type="hidden" name="reportId" value={r.id} /></ActionForm>}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
          {prepare && v.submissions.length > 0 && (
            <ActionForm action={prepareReportAction} submit="Prepare report" className="mt-3 grid gap-2 md:grid-cols-4">
              {hidden}
              <Field label="Period"><select name="period" className={inputCls}>{v.submissions.map((x) => <option key={x.id}>{x.period}</option>)}</select></Field>
              <div className="md:col-span-3"><Field label="Commentary"><textarea name="commentary" required minLength={10} rows={2} className={inputCls} /></Field></div>
            </ActionForm>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
