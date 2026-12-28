import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { borrowerMonitoring, METRIC_LABELS, SUBMISSION_FIELDS } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { submitFiguresAction } from "./actions";

const LABELS: Record<string, string> = { revenue: "Revenue for the quarter", ebitda: "EBITDA for the quarter", interest: "Interest paid", principal_due: "Principal repaid", total_debt: "Total debt at quarter end", current_assets: "Current assets", current_liabilities: "Current liabilities", outside_liabilities: "Total outside liabilities", net_worth: "Tangible net worth" };

export default async function BorrowerMonitoringPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower") notFound();
  const v = await borrowerMonitoring(s.ctx);
  const can = hasPermissionInActiveOrg(s.principal, "submission.make");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Quarterly figures</h1>
        {v.deals.length === 0 ? <Card title="Nothing to submit"><p className="text-sm text-slate-600">Once your loan is disbursed, you submit quarterly figures here, once, and every lender that funded it sees the same submission.</p></Card> : v.deals.map(({ deal }) => {
          const cov = v.covenants.filter((c) => c.dealId === deal.id);
          const subs = v.submissions.filter((x) => x.dealId === deal.id);
          const dueDone = subs.some((x) => x.period === v.due.period);
          return (
            <Card key={deal.id} title={`${deal.code} ${deal.name}`}>
              {cov.length > 0 && <p className="mb-2 text-sm">Covenants: {cov.map((c) => `${METRIC_LABELS[c.metric]} ${c.operator === "min" ? "at least" : "at most"} ${c.threshold}`).join("; ")}.</p>}
              <p className="mb-2 text-sm">{dueDone ? <Badge tone="green">{v.due.period} submitted</Badge> : <>Figures for {v.due.period} are due by {v.due.dueOn}.</>}</p>
              {subs.map((sub) => (
                <div key={sub.id} className="mb-2 rounded border border-slate-200 p-2 text-sm">
                  <p className="font-medium">{sub.period}, submitted {fmtDate(sub.submittedAt)}</p>
                  <ul className="list-disc pl-5">{v.tests.filter((t) => t.submissionId === sub.id).map((t) => { const c = cov.find((x) => x.id === t.covenantId); return <li key={t.id}>{c ? METRIC_LABELS[c.metric] : ""}: {t.value ?? (t.result === "breach" ? "no meaningful value (zero or negative base)" : "no data")} <Badge tone={t.result === "pass" ? "green" : t.result === "breach" ? "red" : "slate"}>{t.result === "breach" ? "breaches the covenant" : t.result.replace("_", " ")}</Badge></li>; })}</ul>
                </div>
              ))}
              {can && (
                <ActionForm action={submitFiguresAction} submit="Submit figures" className="mt-2 grid gap-2 md:grid-cols-3">
                  <input type="hidden" name="dealId" value={deal.id} />
                  <Field label="Quarter"><input name="period" required pattern="\d{4}-Q[1-4]" defaultValue={v.due.period} className={inputCls} /></Field>
                  {SUBMISSION_FIELDS.map((k) => <Field key={k} label={`${LABELS[k]} (₹)`}><input name={k} inputMode="decimal" required={k === "ebitda"} className={inputCls} /></Field>)}
                  <div className="md:col-span-3"><Field label="Note for the arranger (optional)"><textarea name="note" rows={2} className={inputCls} /></Field></div>
                  <p className="text-xs text-slate-600 md:col-span-3">You submit each quarter once. If a figure needs correcting afterwards, raise it with the arranger.</p>
                </ActionForm>
              )}
            </Card>
          );
        })}
      </div>
    </AppShell>
  );
}
