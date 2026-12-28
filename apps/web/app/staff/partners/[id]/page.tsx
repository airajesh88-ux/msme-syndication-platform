import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DomainError, getPartnerOverview } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { AgreementsCard, ContactsCard, Facts, signupFacts } from "@/components/counterparty";
import { Badge, Card, fmtDate, fmtPaise } from "@/components/ui";
import { requireSession } from "@/lib/session";

const statusLabel: Record<string, string> = { active: "Active", pending_agreement: "Waiting for agreement", suspended: "Paused" };
const kycLabel: Record<string, string> = { pending: "Not checked yet", verified: "Verified", failed: "Failed" };

export default async function PartnerDetail({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "partner.view")) notFound();
  const { id } = await params;
  const p = await getPartnerOverview(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const converted = p.referred.filter((r) => r.status === "converted").length;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link href="/staff/partners" className="text-blue-800 underline">Referral partners</Link></p>
        <h1>{p.org.name}</h1>
        <p className="text-sm text-slate-600">
          <code>{p.partner.code}</code> · fee {(p.partner.feeBps / 100).toFixed(2)}% · <Badge tone={p.partner.status === "active" ? "green" : p.partner.status === "suspended" ? "red" : "amber"}>{statusLabel[p.partner.status] ?? p.partner.status}</Badge>
        </p>
        <nav className="flex flex-wrap gap-3 text-sm" aria-label="On this page">
          <a href="#details" className="text-blue-800 underline">Details</a>
          <a href="#contacts" className="text-blue-800 underline">Contacts ({p.contacts.length})</a>
          <a href="#agreements" className="text-blue-800 underline">Agreements ({p.agreements.length})</a>
          <a href="#referrals" className="text-blue-800 underline">Referrals ({p.referred.length})</a>
        </nav>
        <section id="details">
          <Card title="Details">
            <Facts
              items={[
                ["Partner code", <code key="c">{p.partner.code}</code>],
                ["Referral fee", `${(p.partner.feeBps / 100).toFixed(2)}%`],
                ["Status", statusLabel[p.partner.status] ?? p.partner.status],
                ["Identity and sanctions check", `${kycLabel[p.partner.kycStatus] ?? p.partner.kycStatus}${p.partner.kycCheckedAt ? `, ${fmtDate(p.partner.kycCheckedAt)}` : ""}`],
                ["Check note", p.partner.kycNote ?? "—"],
                ["Referrals", `${p.referred.length} referred, ${converted} became deals`],
                ["Added", fmtDate(p.partner.createdAt)],
                ...signupFacts(p.signup),
              ]}
            />
          </Card>
        </section>
        <section id="contacts"><ContactsCard contacts={p.contacts} /></section>
        <section id="agreements"><AgreementsCard agreements={p.agreements} empty="No referral agreement sent yet." /></section>
        <Card title={`Payout bank accounts (${p.bankAccounts.length})`}>
          {p.bankAccounts.length === 0 ? <p className="text-sm text-slate-600">None added yet.</p> : (
            <table>
              <thead><tr><th>Account holder</th><th>Account</th><th>IFSC</th><th>Status</th><th>Added</th></tr></thead>
              <tbody>{p.bankAccounts.map((b, i) => <tr key={i}><td>{b.holderName}</td><td>ending {b.last4}</td><td>{b.ifsc}</td><td>{b.status.replace(/_/g, " ")}</td><td>{fmtDate(b.createdAt)}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <section id="referrals">
          <Card title={`Referrals (${p.referred.length})`}>
            {p.referred.length === 0 ? <p className="text-sm text-slate-600">No referrals yet.</p> : (
              <table>
                <thead><tr><th>Lead</th><th>Company</th><th>Amount asked</th><th>Status</th><th>Deal</th><th>Referred</th></tr></thead>
                <tbody>{p.referred.map((r) => <tr key={r.code}><td><code>{r.code}</code></td><td>{r.companyName}</td><td>{fmtPaise(r.requestedAmountPaise)}</td><td>{r.status}</td><td>{r.dealCode ?? "—"}</td><td>{fmtDate(r.createdAt)}</td></tr>)}</tbody>
              </table>
            )}
          </Card>
        </section>
      </div>
    </AppShell>
  );
}
