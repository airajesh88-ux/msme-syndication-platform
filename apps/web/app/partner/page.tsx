import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { PARTNER_STATUS_LABELS, partnerPortal, TURNOVER_BANDS } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { GettingStarted } from "@/components/getting-started";
import { Alert, Badge, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { SECTORS } from "../staff/leads/labels";
import { acceptAgreementAction, referAction } from "./actions";

export default async function PartnerPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "partner") notFound();
  const canRefer = hasPermissionInActiveOrg(s.principal, "lead.refer");
  const p = canRefer ? await partnerPortal(s.ctx) : { partner: null, agreement: null, leads: [] };
  const canSign = hasPermissionInActiveOrg(s.principal, "partner.agreement.sign");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Partner portal</h1>
        {!p.partner ? (
          <Alert tone="info">Your organisation is not set up as a referral partner yet. Your contact at the arranger can add you.</Alert>
        ) : (
          <>
            <GettingStarted
              steps={[
                { label: "Accept your referral agreement", done: p.agreement?.status === "accepted", hint: "It is below. Someone with signing rights in your organisation accepts it." },
                { label: "Partner check by the arranger", done: p.partner.status === "active", hint: "We check your firm once the agreement is accepted, usually within two working days." },
                { label: "Refer your first business", done: p.leads.length > 0, hint: "Use the referral form below. You see the status of each business you refer." },
              ]}
            />
            <p className="text-sm text-slate-600">Partner code <code>{p.partner.code}</code> · referral fee {(p.partner.feeBps / 100).toFixed(2)}% of the amount disbursed. You see only the businesses you referred.</p>
            {p.agreement && p.agreement.status === "sent" && (
              <Card title="Your referral agreement">
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs">{p.agreement.body}</pre>
                {canSign ? (
                  <ActionForm action={acceptAgreementAction} submit="Accept agreement" className="mt-3 space-y-2">
                    <input type="hidden" name="agreementId" value={p.agreement.id} />
                    <Field label="Your full name"><input name="fullName" required minLength={3} className={inputCls} /></Field>
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirm" required /> I am authorised to accept this agreement for my organisation, and I accept it</label>
                  </ActionForm>
                ) : <p className="mt-2 text-sm text-slate-600">Someone in your organisation with signing rights needs to accept it.</p>}
              </Card>
            )}
            {p.agreement?.status === "accepted" && <p className="text-xs text-slate-500">Agreement accepted by {p.agreement.acceptedName} on {fmtDate(p.agreement.acceptedAt)}.</p>}
            <Card title="Your referrals">
              {p.leads.length === 0 ? <p className="text-sm text-slate-600">No referrals yet.</p> : (
                <table>
                  <thead><tr><th>Reference</th><th>Business</th><th>Amount</th><th>Referred</th><th>Status</th></tr></thead>
                  <tbody>
                    {p.leads.map((l) => (
                      <tr key={l.id}><td>{l.code}</td><td>{l.companyName}</td><td>{fmtPaise(l.requestedAmountPaise)}</td><td>{fmtDate(l.createdAt)}</td><td><Badge tone={l.status === "converted" ? "green" : l.status === "rejected" ? "red" : "blue"}>{PARTNER_STATUS_LABELS[l.status] ?? l.status}</Badge></td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title="Your referral fees">
              <p className="mb-2 text-sm">Paid {fmtPaise(p.earned.paidPaise)}, approved and waiting to be paid {fmtPaise(p.earned.approvedPaise)}, waiting for approval {fmtPaise(p.earned.pendingPaise)}. Amounts are after tax deducted at source.</p>
              {p.payouts.length === 0 ? <p className="text-sm text-slate-600">No referral fees yet. A fee falls due when a business you referred has its loan disbursed.</p> : (
                <table>
                  <thead><tr><th>Deal</th><th>Fee</th><th>Tax deducted</th><th>You receive</th><th>Status</th></tr></thead>
                  <tbody>{p.payouts.map((x) => <tr key={x.id}><td>{x.dealCode ?? ""}</td><td>{fmtPaise(x.grossPaise)}</td><td>{fmtPaise(x.tdsPaise)}</td><td>{fmtPaise(x.netPaise)}</td><td><Badge tone={x.status === "exported" ? "green" : "amber"}>{x.status === "exported" ? "Paid" : x.status === "approved" ? "Approved" : "Awaiting approval"}</Badge></td></tr>)}</tbody>
                </table>
              )}
            </Card>
            {p.partner.status === "active" && (
              <Card title="Refer a business">
                <ActionForm action={referAction} submit="Send referral" className="grid gap-3 md:grid-cols-2">
                  <Field label="Company"><input name="companyName" required minLength={2} className={inputCls} /></Field>
                  <Field label="Contact person"><input name="contactName" required minLength={2} className={inputCls} /></Field>
                  <Field label="Contact email (optional)"><input name="contactEmail" type="email" className={inputCls} /></Field>
                  <Field label="Contact phone (optional)"><input name="contactPhone" inputMode="tel" className={inputCls} /></Field>
                  <Field label="City (optional)"><input name="city" className={inputCls} /></Field>
                  <Field label="Sector"><select name="sector" className={inputCls}>{SECTORS.map((x) => <option key={x}>{x}</option>)}</select></Field>
                  <Field label="Annual turnover"><select name="turnoverBand" className={inputCls}>{TURNOVER_BANDS.map((x) => <option key={x}>{x}</option>)}</select></Field>
                  <Field label="Amount needed (₹, whole rupees)"><input name="requestedAmountRupees" required inputMode="numeric" pattern="[0-9]+" className={inputCls} /></Field>
                  <Field label="What it is for (optional)"><input name="purpose" className={inputCls} /></Field>
                  <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" name="consent" required /> The business agreed that the arranger may contact it about finance</label>
                </ActionForm>
              </Card>
            )}
            {p.partner.status === "suspended" && <Alert tone="warn">Referrals are paused for your organisation. Your contact at the arranger can tell you more.</Alert>}
          </>
        )}
      </div>
    </AppShell>
  );
}
