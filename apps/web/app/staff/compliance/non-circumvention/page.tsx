import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { complianceView, nonCircumventionReport } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";

/** Which lenders saw a borrower, how, and until when the lender agreement protects the introduction (LEG-5). */
export default async function NonCircumventionPage({ searchParams }: { searchParams: Promise<{ borrower?: string }> }) {
  const s = await requireSession();
  const has = (p: string) => hasPermissionInActiveOrg(s.principal, p as never);
  if (s.principal.activeOrgType !== "platform" || !has("lender.view") || !has("control.view")) notFound();
  const { borrower } = await searchParams;
  const v = await complianceView(s.ctx);
  const report = borrower && /^[0-9a-f-]{36}$/i.test(borrower) ? await nonCircumventionReport(s.ctx, borrower) : null;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Non-circumvention report</h1>
        <Card>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <Field label="Borrower"><select name="borrower" defaultValue={borrower} className={inputCls}>{v.borrowers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
            <button type="submit" className={btnSecondaryCls}>Show</button>
          </form>
        </Card>
        {report && (
          <Card title={`Lenders introduced (protection ${report.months} months after last access)`}>
            {report.entries.length === 0 ? <p className="text-sm text-slate-600">No lender has been sent a teaser for this borrower.</p> : (
              <table data-testid="non-circumvention">
                <thead><tr><th>Deal</th><th>Lender</th><th>Teaser sent</th><th>NDA signed</th><th>Room opened</th><th>Downloads</th><th>Last access</th><th>Protected until</th></tr></thead>
                <tbody>{report.entries.map((e, i) => (
                  <tr key={i}><td>{e.dealCode}</td><td>{e.lender}</td><td>{fmtDate(e.teaserSentAt)}</td><td>{e.ndaSignedAt ? `${fmtDate(e.ndaSignedAt)} by ${e.ndaSignedName ?? ""}` : ""}</td><td>{e.roomOpens}</td><td>{e.downloads}</td><td>{fmtDate(e.lastAccess)}</td><td>{fmtDate(e.protectedUntil)}</td></tr>
                ))}</tbody>
              </table>
            )}
            <p className="mt-2 text-xs text-slate-500">Each report is recorded in the audit log. The NDA text and its fingerprint are kept with each deal.</p>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
