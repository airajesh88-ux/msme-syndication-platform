import { notFound } from "next/navigation";
import { lenderPortfolio, METRIC_LABELS } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, fmtDate, fmtPaise } from "@/components/ui";
import { requireSession } from "@/lib/session";

export default async function LenderPortfolioPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender") notFound();
  const v = await lenderPortfolio(s.ctx);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Portfolio</h1>
        {v.funded.length === 0 ? <Card title="No funded loans"><p className="text-sm text-slate-600">Loans you have disbursed through the platform show here with the borrower's quarterly figures and the arranger's reports.</p></Card> : v.funded.map((f) => {
          const subs = v.submissions.filter((x) => x.dealId === f.dealId);
          const reps = v.reports.filter((x) => x.dealId === f.dealId);
          const cov = v.covenants.filter((c) => c.dealId === f.dealId);
          return (
            <Card key={f.id} title={`${f.deal?.code ?? ""} ${f.deal?.name ?? ""}`}>
              <p className="mb-2 text-sm">You disbursed {fmtPaise(f.amountPaise)} on {f.disbursedOn}.</p>
              <h3 className="text-sm font-medium">Borrower submissions</h3>
              {subs.length === 0 ? <p className="text-sm text-slate-600">None yet.</p> : (
                <ul className="mb-2 list-disc pl-5 text-sm">{subs.map((sub) => <li key={sub.id}>{sub.period}: {v.tests.filter((t) => t.submissionId === sub.id).map((t) => { const c = cov.find((x) => x.id === t.covenantId); return <span key={t.id} className="mr-2">{c ? METRIC_LABELS[c.metric] : ""} {t.value ?? "n/a"} <Badge tone={t.result === "pass" ? "green" : t.result === "breach" ? "red" : "slate"}>{t.result.replace("_", " ")}</Badge></span>; })}</li>)}</ul>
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
