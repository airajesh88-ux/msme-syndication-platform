import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { lenderPortfolio, lenderWaivers, METRIC_LABELS } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { decideWaiverAction } from "./actions";
import { requireSession } from "@/lib/session";

export default async function LenderPortfolioPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender") notFound();
  const v = await lenderPortfolio(s.ctx);
  const waivers = await lenderWaivers(s.ctx);
  const mayDecide = hasPermissionInActiveOrg(s.principal, "waiver.consent");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Portfolio</h1>
        {waivers.length > 0 && (
          <Card title="Waiver requests">
            <p className="mb-2 text-sm text-slate-600">The arranger asks every funding lender before a covenant breach is waived. One refusal keeps the breach open.</p>
            <ul className="space-y-2 text-sm" data-testid="lender-waivers">
              {waivers.map((w) => (
                <li key={w.waiverId} className="rounded border border-slate-200 p-2">
                  <div className="flex flex-wrap items-center gap-2"><strong>{w.deal?.code} {w.deal?.name}</strong><Badge tone={w.status === "approved" ? "green" : w.status === "refused" ? "red" : "amber"}>{w.status.replace("_", " ")}</Badge><span className="text-slate-500">your answer: {w.myDecision}</span></div>
                  <div className="text-xs text-slate-600">{w.reason}</div>
                  {mayDecide && w.myDecision === "pending" && w.status === "awaiting_lenders" && (
                    <ActionForm action={decideWaiverAction} submit="Record our answer" submitClassName={btnSecondaryCls} className="mt-2 flex flex-wrap gap-2">
                      <input type="hidden" name="waiverId" value={w.waiverId} />
                      <select name="decision" className={`${inputCls} w-40`} aria-label="Our answer"><option value="consent">We consent</option><option value="refuse">We refuse</option></select>
                      <input name="note" placeholder="Note (needed to refuse)" aria-label="Note" className={`${inputCls} w-72`} />
                    </ActionForm>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
        {v.funded.length === 0 ? <Card title="No funded loans"><p className="text-sm text-slate-600">Loans you have disbursed through the platform show here with the borrower's quarterly figures and the arranger's reports.</p></Card> : v.funded.map((f) => {
          const subs = v.submissions.filter((x) => x.dealId === f.dealId);
          const reps = v.reports.filter((x) => x.dealId === f.dealId);
          const cov = v.covenants.filter((c) => c.dealId === f.dealId);
          return (
            <Card key={f.id} title={`${f.deal?.code ?? ""} ${f.deal?.name ?? ""}`}>
              <p className="mb-2 text-sm">You disbursed {fmtPaise(f.amountPaise)} on {f.disbursedOn}.</p>
              <h3 className="text-sm font-medium">Borrower submissions</h3>
              {subs.length === 0 ? <p className="text-sm text-slate-600">None yet.</p> : (
                <ul className="mb-2 list-disc pl-5 text-sm">{subs.map((sub) => <li key={sub.id}>{sub.period}: {v.tests.filter((t) => t.submissionId === sub.id).map((t) => { const c = cov.find((x) => x.id === t.covenantId); return <span key={t.id} className="mr-2">{c ? METRIC_LABELS[c.metric] : ""} {t.value ?? (t.result === "breach" ? "no meaningful value" : "n/a")} <Badge tone={t.result === "pass" ? "green" : t.result === "breach" ? "red" : "slate"}>{t.result.replace("_", " ")}</Badge></span>; })}</li>)}</ul>
              )}
              <h3 className="text-sm font-medium">Reports from the arranger</h3>
              {reps.length === 0 ? <p className="text-sm text-slate-600">None released yet.</p> : reps.map((r) => <details key={r.id} className="text-sm"><summary>{r.period}, released {r.releasedAt ? fmtDate(r.releasedAt) : ""}</summary><pre className="whitespace-pre-wrap text-xs">{r.body}</pre></details>)}
            </Card>
          );
        })}
      </div>
    </AppShell>
  );
}
