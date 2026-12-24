import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { lenderOpportunities } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnDangerCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { declineAction, ndaAction } from "./actions";

type Teaser = { headline: string; sector: string; loanType: string; amountCrore: number; tenorMonths: number | null; revenueBand: string; ebitdaMarginPct: number | null; dscrWithProposed: number | null; debtToEbitda: number | null; securityCover: number | null; securityTypes: string[]; yearsInBusiness: string };
const n = (v: number | null, suffix = "") => (v === null ? "not available" : `${v}${suffix}`);

export default async function OpportunitiesPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender" || !hasPermissionInActiveOrg(s.principal, "deal_room.view")) notFound();
  const rows = await lenderOpportunities(s.ctx);
  const canSign = hasPermissionInActiveOrg(s.principal, "nda.sign");
  const canAct = hasPermissionInActiveOrg(s.principal, "commitment.make");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Opportunities</h1>
        <p className="text-sm text-slate-600">Each opportunity starts as an anonymous teaser. Signing the non-disclosure agreement opens the deal room for a limited time; every view and download is recorded.</p>
        {rows.length === 0 && <Card><p className="text-sm text-slate-600">No opportunities yet.</p></Card>}
        {rows.map((r) => {
          const t = r.teaser as Teaser | null;
          return (
            <Card key={r.id} title={t?.headline ?? "Opportunity"} actions={<Badge tone={r.status === "nda_signed" ? "green" : r.status === "teaser_sent" ? "amber" : "slate"}>{r.status === "nda_signed" ? "Deal room open" : r.status === "teaser_sent" ? "Teaser" : r.status}</Badge>}>
              {t && (
                <dl className="grid gap-2 text-sm md:grid-cols-4" data-testid="teaser">
                  <div><dt className="text-slate-500">Sector</dt><dd>{t.sector}</dd></div>
                  <div><dt className="text-slate-500">Facility</dt><dd>{t.loanType}, about ₹{t.amountCrore} crore{t.tenorMonths ? `, ${t.tenorMonths} months` : ""}</dd></div>
                  <div><dt className="text-slate-500">Revenue</dt><dd>{t.revenueBand}</dd></div>
                  <div><dt className="text-slate-500">Years in business</dt><dd>{t.yearsInBusiness}</dd></div>
                  <div><dt className="text-slate-500">EBITDA margin</dt><dd>{n(t.ebitdaMarginPct, "%")}</dd></div>
                  <div><dt className="text-slate-500">DSCR with the loan</dt><dd>{n(t.dscrWithProposed, "x")}</dd></div>
                  <div><dt className="text-slate-500">Debt to EBITDA</dt><dd>{n(t.debtToEbitda, "x")}</dd></div>
                  <div><dt className="text-slate-500">Security cover</dt><dd>{n(t.securityCover, "x")}</dd></div>
                </dl>
              )}
              {r.status === "teaser_sent" && (
                <div className="mt-3 space-y-3">
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs">{r.ndaBody}</pre>
                  {canSign && (
                    <ActionForm action={ndaAction} submit="Sign the NDA and open the deal room" className="space-y-2">
                      <input type="hidden" name="dealLenderId" value={r.id} />
                      <Field label="Your full name"><input name="fullName" required minLength={3} className={inputCls} /></Field>
                      <label className="flex gap-2 text-sm"><input type="checkbox" name="confirm" required />I sign this agreement for my organisation (test signature)</label>
                    </ActionForm>
                  )}
                </div>
              )}
              {r.status === "nda_signed" && r.deal && <p className="mt-3 text-sm"><Link className="text-blue-700 underline" href={`/lender/deals/${r.dealId}`}>Open the deal room for {r.deal.code}</Link> · NDA signed by {r.ndaSignedName}, {fmtDate(r.ndaSignedAt)}</p>}
              {canAct && ["teaser_sent", "nda_signed"].includes(r.status) && (
                <details className="mt-3"><summary className="cursor-pointer text-sm">Decline this opportunity</summary>
                  <ActionForm action={declineAction} submit="Decline" submitClassName={btnDangerCls} className="mt-2 flex gap-2">
                    <input type="hidden" name="dealLenderId" value={r.id} />
                    <input name="reason" required minLength={5} placeholder="Why" className={inputCls} />
                  </ActionForm>
                </details>
              )}
              {r.status === "declined" && <p className="mt-2 text-sm text-slate-600">You declined: {r.declinedReason}</p>}
            </Card>
          );
        })}
      </div>
    </AppShell>
  );
}
