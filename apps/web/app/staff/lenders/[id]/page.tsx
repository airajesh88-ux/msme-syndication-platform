import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import Link from "next/link";
import { DomainError, getLender, getLenderExtras, LENDER_STATUS_LABELS, LENDER_TYPES, type LenderProfile } from "@msme/core";
import { AgreementsCard, ContactsCard, Facts, signupFacts } from "@/components/counterparty";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { ProfileDiff, ProfileView } from "@/components/profile-view";
import { Badge, btnSecondaryCls, Card, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { decideProfileAction, issueAgreementAction, lenderKybAction, lenderStatusAction, signatoryKycAction } from "../actions";

const kycTone = (s: string) => (s === "verified" ? "green" : s === "failed" ? "red" : "amber");
const kycLabel = (s: string) => ({ verified: "Verified", failed: "Failed", manual_review: "Manual review", not_started: "Not checked" })[s] ?? s;

export default async function LenderDetail({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "lender.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [l, x] = await Promise.all([getLender(s.ctx, id), getLenderExtras(s.ctx, id)]).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const canManage = hasPermissionInActiveOrg(s.principal, "lender.manage");
  const canApprove = hasPermissionInActiveOrg(s.principal, "lender.profile.approve");
  const signed = l.agreements.find((a) => a.status === "signed");
  const sent = l.agreements.find((a) => a.status === "sent");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link href="/staff/lenders" className="text-blue-800 underline">Lenders</Link></p>
        <h1>{l.orgName}</h1>
        <p className="text-sm text-slate-600">
          <code>{l.lender.code}</code> · {LENDER_TYPES[l.lender.lenderType as keyof typeof LENDER_TYPES]} · fee {(l.lender.feeBps / 100).toFixed(2)}% · <Badge tone={l.lender.status === "active" ? "green" : l.lender.status === "suspended" ? "red" : "amber"}>{LENDER_STATUS_LABELS[l.lender.status]}</Badge>
          {l.lender.suspendedReason && <> · {l.lender.suspendedReason}</>}
        </p>
        <nav className="flex flex-wrap gap-3 text-sm" aria-label="On this page">
          <a href="#details" className="text-blue-800 underline">Details</a>
          <a href="#contacts" className="text-blue-800 underline">Contacts ({x.contacts.length})</a>
          <a href="#agreements" className="text-blue-800 underline">Agreements ({x.agreements.length})</a>
          <a href="#deals" className="text-blue-800 underline">Deals and commitments</a>
        </nav>
        <section id="details">
          <Card title="Details">
            <Facts
              items={[
                ["Legal name", l.lender.legalName ?? "Not given yet"],
                ["Lender code", <code key="c">{l.lender.code}</code>],
                ["Kind of lender", LENDER_TYPES[l.lender.lenderType as keyof typeof LENDER_TYPES] ?? l.lender.lenderType],
                ["Regulator registration", l.lender.regulatorRef ?? "Not given"],
                ["PAN", l.lender.panLast4 ? `ending ${l.lender.panLast4}` : "Not given"],
                ["Registered address", l.lender.registeredAddress ?? "Not given"],
                ["Fee from the lender", `${(l.lender.feeBps / 100).toFixed(2)}%`],
                ["Status", LENDER_STATUS_LABELS[l.lender.status] ?? l.lender.status],
                ["Active since", fmtDate(l.lender.activatedAt)],
                ["Added", fmtDate(l.lender.createdAt)],
                ...signupFacts(x.signup),
              ]}
            />
          </Card>
        </section>
        <section id="contacts"><ContactsCard contacts={x.contacts} /></section>
        <section id="agreements"><AgreementsCard agreements={x.agreements} empty="No agreement sent yet. It can be sent once the entity and a signatory are verified." /></section>
        <Card title="Entity">
          <p className="text-sm">{l.lender.legalName ?? "No legal name yet"} · registration {l.lender.regulatorRef ?? "not given"} · PAN {l.lender.panLast4 ? `ending ${l.lender.panLast4}` : "not given"}</p>
          <p className="mt-1 text-sm">Entity check: <Badge tone={kycTone(l.lender.kybStatus)}>{kycLabel(l.lender.kybStatus)}</Badge> {fmtDate(l.lender.kybCheckedAt)}</p>
          {canManage && <ActionForm action={lenderKybAction} submit="Run entity check" submitClassName={btnSecondaryCls} className="mt-2"><input type="hidden" name="lenderId" value={l.lender.id} /></ActionForm>}
        </Card>
        <Card title="Authorised signatories">
          {l.signatories.length === 0 ? <p className="text-sm text-slate-600">The lender has not listed any signatories yet.</p> : (
            <table>
              <thead><tr><th>Name</th><th>Role</th><th>Email</th><th>Identity check</th>{canManage && <th />}</tr></thead>
              <tbody>
                {l.signatories.map((x) => (
                  <tr key={x.id}>
                    <td>{x.fullName}</td><td>{x.designation}</td><td>{x.email}</td>
                    <td><Badge tone={kycTone(x.kycStatus)}>{kycLabel(x.kycStatus)}</Badge></td>
                    {canManage && <td><ActionForm action={signatoryKycAction} submit="Run identity check" submitClassName={btnSecondaryCls}><input type="hidden" name="lenderId" value={l.lender.id} /><input type="hidden" name="signatoryId" value={x.id} /></ActionForm></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Agreement status">
          {signed ? <p className="text-sm">Version {signed.docVersion} signed by {signed.signedName} on {fmtDate(signed.signedAt)}.</p>
            : sent ? <p className="text-sm">Version {sent.docVersion} sent on {fmtDate(sent.createdAt)}, waiting for a signatory.</p>
            : <p className="text-sm text-slate-600">Not sent yet. It can be sent once the entity and a signatory are verified.</p>}
          {canManage && !signed && <ActionForm action={issueAgreementAction} submit={sent ? "Send a fresh copy" : "Send agreement"} submitClassName={btnSecondaryCls} className="mt-2"><input type="hidden" name="lenderId" value={l.lender.id} /></ActionForm>}
        </Card>
        {l.pending && (
          <Card title={`Profile version ${l.pending.versionNo} to check`}>
            <p className="mb-2 text-sm">Lender's note: {l.pending.changeNote}</p>
            <ProfileDiff diff={l.pendingDiff} />
            {canApprove && l.pending.changeRequestId && (
              <div className="mt-3 flex flex-wrap gap-4">
                <ActionForm action={decideProfileAction} submit="Approve" className="flex gap-2">
                  <input type="hidden" name="lenderId" value={l.lender.id} /><input type="hidden" name="changeRequestId" value={l.pending.changeRequestId} /><input type="hidden" name="decision" value="approve" />
                  <input name="comment" placeholder="Comment (optional)" aria-label="Approval comment" className={`${inputCls} w-56`} />
                </ActionForm>
                <ActionForm action={decideProfileAction} submit="Send back" submitClassName={btnSecondaryCls} className="flex gap-2">
                  <input type="hidden" name="lenderId" value={l.lender.id} /><input type="hidden" name="changeRequestId" value={l.pending.changeRequestId} /><input type="hidden" name="decision" value="reject" />
                  <input name="comment" required minLength={5} placeholder="Reason" aria-label="Reason for sending back" className={`${inputCls} w-56`} />
                </ActionForm>
              </div>
            )}
          </Card>
        )}
        <Card title={l.active ? `Requirement profile: version ${l.active.versionNo}` : "Requirement profile"}>
          {l.active ? <ProfileView profile={l.active.profile as LenderProfile} /> : <p className="text-sm text-slate-600">No approved profile yet.</p>}
          {l.versions.length > 1 && <p className="mt-2 text-xs text-slate-500">Versions: {l.versions.map((v) => `${v.versionNo} ${v.status}`).join(" · ")}</p>}
        </Card>
        <section id="deals">
        <Card title={`Deals offered (${x.dealsOffered.length})`}>
          {x.dealsOffered.length === 0 ? <p className="text-sm text-slate-600">None yet.</p> : (
            <table>
              <thead><tr><th>Deal</th><th>Stage</th><th>Teaser sent</th><th>NDA signed</th></tr></thead>
              <tbody>{x.dealsOffered.map((d) => <tr key={d.dealCode}><td>{d.dealCode} · {d.dealName}</td><td>{d.status.replace(/_/g, " ")}</td><td>{fmtDate(d.sentAt)}</td><td>{d.signedAt ? `${fmtDate(d.signedAt)} by ${d.signedName ?? "—"}` : "—"}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card title={`Commitments (${x.commitments.length})`}>
          {x.commitments.length === 0 ? <p className="text-sm text-slate-600">None yet.</p> : (
            <table>
              <thead><tr><th>Deal</th><th>Amount</th><th>Rate</th><th>Tenor</th><th>Status</th><th>Allocated</th></tr></thead>
              <tbody>{x.commitments.map((c, i) => <tr key={`${c.dealCode}-${i}`}><td>{c.dealCode} · {c.dealName}</td><td>{fmtPaise(c.amountPaise)}</td><td>{(c.rateBps / 100).toFixed(2)}%</td><td>{c.tenorMonths} months</td><td>{c.status}</td><td>{c.allocatedPaise != null ? fmtPaise(c.allocatedPaise) : "—"}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
        </section>
        <Card title="Deals shared">
          {l.grants.length === 0 ? <p className="text-sm text-slate-600">None.</p> : (
            <ul className="text-sm">{l.grants.map(({ grant, dealCode, dealName }) => <li key={grant.id}>{dealCode} · {dealName} · until {fmtDate(grant.expiresAt)}{grant.revokedAt ? " (revoked)" : ""}</li>)}</ul>
          )}
        </Card>
        {canManage && signed && (
          <Card title={l.lender.status === "active" ? "Pause this lender" : "Resume this lender"}>
            <ActionForm action={lenderStatusAction} submit={l.lender.status === "active" ? "Pause" : "Resume"} submitClassName={btnSecondaryCls} className="flex flex-wrap gap-2">
              <input type="hidden" name="lenderId" value={l.lender.id} />
              <input type="hidden" name="status" value={l.lender.status === "active" ? "suspended" : "active"} />
              <input name="reason" required minLength={5} placeholder="Reason" aria-label="Reason" className={`${inputCls} w-64`} />
            </ActionForm>
            <p className="mt-1 text-xs text-slate-500">Pausing hides every deal from the lender at once.</p>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
