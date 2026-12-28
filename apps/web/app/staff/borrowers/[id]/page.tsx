import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DomainError, getBorrowerOverview, STATE_LABELS, type DealState } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { AgreementsCard, ContactsCard, Facts, signupFacts } from "@/components/counterparty";
import { Badge, Card, fmtDate, fmtPaise } from "@/components/ui";
import { requireSession } from "@/lib/session";

const kyb: Record<string, string> = { verified: "Verified", failed: "Failed", manual_review: "Manual review", not_started: "Not checked" };

export default async function BorrowerDetail({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "borrower.view")) notFound();
  const { id } = await params;
  const b = await getBorrowerOverview(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const canOpenDeals = hasPermissionInActiveOrg(s.principal, "deal.view");
  const canOpenLeads = hasPermissionInActiveOrg(s.principal, "lead.manage");
  const p = b.profile;
  const d = (b.signup?.details ?? {}) as Record<string, unknown>;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link href="/staff/borrowers" className="text-blue-800 underline">Borrowers</Link></p>
        <h1>{b.org.name}</h1>
        <nav className="flex flex-wrap gap-3 text-sm" aria-label="On this page">
          <a href="#details" className="text-blue-800 underline">Details</a>
          <a href="#contacts" className="text-blue-800 underline">Contacts ({b.contacts.length})</a>
          <a href="#agreements" className="text-blue-800 underline">Agreements ({b.agreements.length})</a>
          <a href="#deals" className="text-blue-800 underline">Deals ({b.deals.length})</a>
          <a href="#invoices" className="text-blue-800 underline">Invoices ({b.invoices.length})</a>
          <a href="#documents" className="text-blue-800 underline">Documents ({b.documents.length})</a>
        </nav>
        <section id="details">
          <Card title="Details">
            <Facts
              items={[
                ["Legal name", p?.legalName ?? "Not given yet"],
                ["Constitution", p?.constitution ?? "—"],
                ["PAN", p?.panLast4 ? `ending ${p.panLast4}` : "Not given"],
                ["GSTIN", p?.gstin ?? "—"],
                ["CIN", p?.cin ?? "—"],
                ["Incorporated", p?.incorporatedOn ?? "—"],
                ["Registered address", p?.registeredAddress ?? "—"],
                ["Entity check", p ? `${kyb[p.kybStatus] ?? p.kybStatus}${p.kybCheckedAt ? `, ${fmtDate(p.kybCheckedAt)}` : ""}` : "Not started"],
                ["Organisation status", b.org.status === "active" ? "Active" : b.org.status],
                ["On the platform since", fmtDate(b.org.createdAt)],
                ...signupFacts(b.signup),
                ...(b.signup
                  ? ([
                      ["City (from sign-up)", String(d.city ?? "—")],
                      ["Sector (from sign-up)", String(d.sector ?? "—")],
                      ["Turnover (from sign-up)", String(d.turnoverBand ?? "—")],
                    ] as [string, string][])
                  : []),
              ]}
            />
          </Card>
        </section>
        <section id="contacts"><ContactsCard contacts={b.contacts} /></section>
        <section id="agreements"><AgreementsCard agreements={b.agreements} empty="No mandate letter, term sheet or consent yet." /></section>
        <section id="deals">
          <Card title={`Deals (${b.deals.length})`}>
            {b.deals.length === 0 ? <p className="text-sm text-slate-600">No deals yet.</p> : (
              <table>
                <thead><tr><th>Deal</th><th>Amount</th><th>Loan type</th><th>Stage</th><th>Created</th></tr></thead>
                <tbody>
                  {b.deals.map((x) => (
                    <tr key={x.id}>
                      <td>{canOpenDeals ? <Link className="text-blue-700 underline" href={`/staff/deals/${x.id}`}>{x.code}</Link> : x.code} · {x.name}</td>
                      <td>{fmtPaise(x.amountPaise)}</td>
                      <td>{x.loanType}</td>
                      <td>{x.state ? (STATE_LABELS[x.state as DealState] ?? x.state) : "—"}</td>
                      <td>{fmtDate(x.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {b.leads.length > 0 && (
            <Card title={`Leads (${b.leads.length})`}>
              <table>
                <thead><tr><th>Lead</th><th>Contact</th><th>Source</th><th>Status</th><th>Created</th></tr></thead>
                <tbody>
                  {b.leads.map((l) => (
                    <tr key={l.id}>
                      <td>{canOpenLeads ? <Link className="text-blue-700 underline" href={`/staff/leads/${l.id}`}>{l.code}</Link> : l.code}</td>
                      <td>{l.contactName}</td>
                      <td>{l.source}</td>
                      <td>{l.status}</td>
                      <td>{fmtDate(l.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </section>
        <section id="invoices">
          <Card title={`Fee invoices (${b.invoices.length})`}>
            {b.invoices.length === 0 ? <p className="text-sm text-slate-600">No invoices yet.</p> : (
              <table>
                <thead><tr><th>Invoice</th><th>Deal</th><th>Total</th><th>Due</th><th>Status</th></tr></thead>
                <tbody>{b.invoices.map((i) => <tr key={i.invoiceNo}><td>{i.invoiceNo}</td><td>{i.dealCode ?? "—"}</td><td>{fmtPaise(i.totalPaise)}</td><td>{i.dueOn}</td><td><Badge tone={i.status === "paid" ? "green" : i.status === "cancelled" ? "slate" : "amber"}>{i.status}</Badge></td></tr>)}</tbody>
              </table>
            )}
          </Card>
        </section>
        <section id="documents">
          <Card title={`Documents (${b.documents.length})`}>
            {b.documents.length === 0 ? <p className="text-sm text-slate-600">No documents uploaded yet.</p> : (
              <table>
                <thead><tr><th>Document</th><th>Category</th><th>Deal</th><th>Version</th><th>Review</th><th>Updated</th></tr></thead>
                <tbody>{b.documents.map((x) => <tr key={x.id}><td>{x.title}</td><td>{x.category.replace(/_/g, " ")}</td><td>{x.dealCode ?? "—"}</td><td>{x.currentVersion}</td><td>{x.reviewStatus}</td><td>{fmtDate(x.updatedAt)}</td></tr>)}</tbody>
              </table>
            )}
            <p className="mt-2 text-xs text-slate-500">Open and download files from the deal's Data page.</p>
          </Card>
        </section>
      </div>
    </AppShell>
  );
}
