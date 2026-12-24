import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { complianceView, DATA_REQUEST_KINDS, listVendors } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { dataRequestAction, grievanceAction, holdAction, partnerCheckAction, releaseHoldAction, reviewAction, screenAction, vendorAction } from "./actions";

export default async function CompliancePage() {
  const s = await requireSession();
  const has = (p: string) => hasPermissionInActiveOrg(s.principal, p as never);
  if (s.principal.activeOrgType !== "platform" || !has("control.view")) notFound();
  const v = await complianceView(s.ctx);
  const vendorList = await listVendors(s.ctx);
  const controlManage = has("control.manage");
  const manage = has("grievance.manage");
  const run = has("screening.run");
  const review = has("screening.review");
  const open = v.grievances.filter(({ g }) => g.status !== "resolved");
  const holdsMay = has("legal_hold.manage");
  const openRequests = v.dataRequests.filter(({ d }) => d.status === "open" || d.status === "in_progress");
  const entityName = (type: string, id: string) => (type === "deal" ? v.deals.find((d) => d.id === id)?.code : type === "borrower" ? v.borrowers.find((b) => b.id === id)?.name : null) ?? `${type} ${id.slice(0, 8)}`;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Compliance</h1>
        {has("lender.view") && <p className="text-sm"><a className="text-blue-700 underline" href="/staff/compliance/non-circumvention">Non-circumvention report</a>: which lenders saw a borrower, and until when the introduction is protected.</p>}
        <Card title={`Complaints (${open.length} open)`}>
          {v.grievances.length === 0 ? <p className="text-sm text-slate-600">No complaints.</p> : (
            <table>
              <thead><tr><th>Reference</th><th>From</th><th>Category</th><th>Complaint</th><th>Due</th><th>Status</th><th></th></tr></thead>
              <tbody>{v.grievances.map(({ g, org }) => (
                <tr key={g.id}>
                  <td>{g.ref}</td><td>{org}</td><td>{g.category.replace("_", " ")}</td><td className="max-w-xs text-xs">{g.description}</td><td>{fmtDate(g.dueAt)}</td>
                  <td><Badge tone={g.status === "resolved" ? "green" : g.status === "escalated" ? "red" : "amber"}>{g.status.replace("_", " ")}{g.escalationLevel ? ` (level ${g.escalationLevel})` : ""}</Badge>{g.resolution ? <div className="text-xs text-slate-500">{g.resolution}</div> : null}</td>
                  <td>{manage && g.status !== "resolved" && (
                    <ActionForm action={grievanceAction} submit="Save" submitClassName={btnSecondaryCls} className="flex flex-col gap-1">
                      <input type="hidden" name="grievanceId" value={g.id} />
                      <select name="status" className={inputCls} aria-label="Complaint status"><option value="in_progress">In progress</option><option value="resolved">Resolved</option></select>
                      <textarea name="resolution" rows={2} placeholder="Resolution sent to the complainant" aria-label="Resolution" className={`${inputCls} w-56`} />
                    </ActionForm>
                  )}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Card>
        <Card title={`Data-rights requests (${openRequests.length} open)`}>
          <p className="mb-2 text-sm text-slate-600">Requests from borrowers, promoters, guarantors, lenders and partners to see, correct or erase their personal data. Each has a time limit; late requests become exceptions.</p>
          {v.dataRequests.length === 0 ? <p className="text-sm text-slate-600">No requests.</p> : (
            <table data-testid="data-requests">
              <thead><tr><th>Reference</th><th>From</th><th>Request</th><th>Details</th><th>Due</th><th>Status</th><th></th></tr></thead>
              <tbody>{v.dataRequests.map(({ d, org }) => (
                <tr key={d.id}>
                  <td>{d.ref}</td><td>{org}</td><td>{DATA_REQUEST_KINDS[d.kind as keyof typeof DATA_REQUEST_KINDS] ?? d.kind}</td><td className="max-w-xs text-xs">{d.details}</td><td>{fmtDate(d.dueAt)}</td>
                  <td><Badge tone={d.status === "completed" ? "green" : d.status === "refused" ? "slate" : d.escalatedAt ? "red" : "amber"}>{d.status.replace("_", " ")}</Badge>{d.response ? <div className="text-xs text-slate-500">{d.response}</div> : null}</td>
                  <td>{manage && (d.status === "open" || d.status === "in_progress") && (
                    <ActionForm action={dataRequestAction} submit="Save" submitClassName={btnSecondaryCls} className="flex flex-col gap-1">
                      <input type="hidden" name="requestId" value={d.id} />
                      <select name="status" className={inputCls} aria-label="Request status"><option value="in_progress">In progress</option><option value="completed">Completed</option><option value="refused">Refused, with the legal reason</option></select>
                      <textarea name="response" rows={2} placeholder="Answer sent to the person" aria-label="Answer" className={`${inputCls} w-56`} />
                    </ActionForm>
                  )}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Card>

        <Card title={`Legal holds (${v.holds.length} standing)`}>
          <p className="mb-2 text-sm text-slate-600">While a hold stands, the nightly retention job deletes nothing from those records. A second person releases it.</p>
          {v.holds.length > 0 && (
            <ul className="mb-3 space-y-2 text-sm" data-testid="legal-holds">
              {v.holds.map((h) => (
                <li key={h.id} className="rounded border border-slate-200 p-2">
                  <div><strong>{entityName(h.entityType, h.entityId)}</strong> <span className="text-slate-500">({h.entityType}) since {fmtDate(h.placedAt)}</span></div>
                  <div className="text-xs text-slate-600">{h.reason}</div>
                  {holdsMay && (
                    <ActionForm action={releaseHoldAction} submit="Release" submitClassName={btnSecondaryCls} className="mt-1 flex flex-wrap gap-2">
                      <input type="hidden" name="holdId" value={h.id} />
                      <input name="note" required minLength={20} placeholder="Why the hold can end" aria-label="Release note" className={`${inputCls} w-80`} />
                    </ActionForm>
                  )}
                </li>
              ))}
            </ul>
          )}
          {holdsMay && (
            <ActionForm action={holdAction} submit="Place legal hold" className="grid gap-2 md:grid-cols-3">
              <select name="target" className={inputCls} aria-label="Records to hold">
                <optgroup label="Deals">{v.deals.map((d) => <option key={d.id} value={`deal:${d.id}`}>{d.code} {d.name}</option>)}</optgroup>
                <optgroup label="Borrowers">{v.borrowers.map((b) => <option key={b.id} value={`borrower:${b.id}`}>{b.name}</option>)}</optgroup>
              </select>
              <input name="reason" required minLength={20} placeholder="Why (dispute, notice, inquiry)" aria-label="Reason for the hold" className={`${inputCls} md:col-span-2`} />
            </ActionForm>
          )}
        </Card>

        <Card title="Vendors and data processors">
          <p className="mb-2 text-sm text-slate-600">Who holds or processes data for the arranger, where, and the due diligence on each.</p>
          <table data-testid="vendors">
            <thead><tr><th>Vendor</th><th>Service and data</th><th>Where</th><th>Due diligence</th><th></th></tr></thead>
            <tbody>{vendorList.map((x) => (
              <tr key={x.id}>
                <td><strong>{x.name}</strong><div className="text-xs text-slate-500">{x.status.replace("_", " ")}, {x.criticality} criticality</div></td>
                <td className="max-w-xs text-xs">{x.service}. {x.dataHeld}</td>
                <td className="text-xs">{x.dataLocation}</td>
                <td><Badge tone={x.dueDiligence === "done" ? "green" : x.dueDiligence === "in_progress" ? "amber" : "red"}>{x.dueDiligence.replace("_", " ")}</Badge><div className="text-xs text-slate-500">Contract {x.contractSigned ? "signed" : "not signed"}; data processing terms {x.dpaSigned ? "signed" : "not signed"}{x.lastReviewedOn ? `; reviewed ${x.lastReviewedOn}` : ""}</div>{x.notes ? <div className="text-xs text-slate-500">{x.notes}</div> : null}</td>
                <td>{controlManage && (
                  <ActionForm action={vendorAction} submit="Save" submitClassName={btnSecondaryCls} className="flex flex-col gap-1">
                    <input type="hidden" name="vendorId" value={x.id} />
                    <select name="dueDiligence" defaultValue={x.dueDiligence} className={inputCls} aria-label="Due diligence"><option value="not_started">Not started</option><option value="in_progress">In progress</option><option value="done">Done</option></select>
                    <label className="text-xs"><input type="checkbox" name="contractSigned" defaultChecked={x.contractSigned} /> Contract signed</label>
                    <label className="text-xs"><input type="checkbox" name="dpaSigned" defaultChecked={x.dpaSigned} /> Data processing terms signed</label>
                    <input type="date" name="lastReviewedOn" aria-label="Reviewed on" className={inputCls} />
                    <input name="notes" placeholder="What was checked" aria-label="What was checked" className={`${inputCls} w-56`} />
                  </ActionForm>
                )}</td>
              </tr>
            ))}</tbody>
          </table>
        </Card>

        <Card title="Referral partners: identity check and screening">
          <p className="mb-2 text-sm text-slate-600">A partner is paid only after its registration and bank documents are checked and its name is screened.</p>
          <ul className="space-y-2 text-sm" data-testid="partner-checks">
            {v.partners.map((p) => (
              <li key={p.id} className="rounded border border-slate-200 p-2">
                <div className="flex flex-wrap items-center gap-2"><strong>{p.name}</strong> <span className="text-slate-500">{p.code}</span> <Badge tone={p.kycStatus === "verified" ? "green" : p.kycStatus === "failed" ? "red" : "amber"}>{p.kycStatus}</Badge>{p.kycCheckedAt && <span className="text-xs text-slate-500">{fmtDate(p.kycCheckedAt)}</span>}</div>
                {review && p.kycStatus !== "verified" && (
                  <ActionForm action={partnerCheckAction} submit="Record" submitClassName={btnSecondaryCls} className="mt-2 flex flex-wrap items-end gap-2">
                    <input type="hidden" name="partnerId" value={p.id} />
                    <select name="decision" className={`${inputCls} w-36`}><option value="verified">Verified</option><option value="failed">Failed</option></select>
                    <input name="note" required minLength={10} placeholder="What was checked" className={`${inputCls} w-80`} />
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Sanctions and PEP screening">
          <p className="mb-2 text-sm text-slate-600">Test lists only in the proof of concept: a name containing “Sanctioned” matches the sanctions list, and “Minister” or “PEP” the politically exposed persons list.</p>
          {run && (
            <ActionForm action={screenAction} submit="Screen borrower" className="mb-3 flex gap-2">
              <select name="orgId" className={inputCls} aria-label="Borrower to screen">{v.borrowers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
            </ActionForm>
          )}
          {v.screenings.length === 0 ? <p className="text-sm text-slate-600">No screenings yet.</p> : (
            <table>
              <thead><tr><th>When</th><th>Borrower</th><th>Name screened</th><th>Result</th><th>Review</th></tr></thead>
              <tbody>{v.screenings.map(({ s: sc, org }) => (
                <tr key={sc.id}>
                  <td>{fmtDate(sc.screenedAt)}</td><td>{org}</td><td>{sc.name}</td>
                  <td>{sc.result === "clear" ? <Badge tone="green">Clear</Badge> : <><Badge tone="red">Possible match</Badge><div className="text-xs">{(sc.matches as { list: string; score: number }[]).map((m) => `${m.list} (${m.score})`).join(", ")}</div></>}</td>
                  <td>{sc.reviewStatus === "pending" ? (review ? (
                    <ActionForm action={reviewAction} submit="Record" submitClassName={btnSecondaryCls} className="flex flex-wrap gap-1">
                      <input type="hidden" name="screeningId" value={sc.id} />
                      <select name="decision" className={inputCls} aria-label="Screening decision"><option value="cleared">Cleared (false match)</option><option value="confirmed">Confirmed match</option></select>
                      <input name="note" required minLength={10} placeholder="Basis" aria-label="Basis for decision" className={`${inputCls} w-40`} />
                    </ActionForm>
                  ) : <Badge tone="amber">Waiting for risk</Badge>) : sc.reviewStatus === "not_needed" ? "—" : <><Badge tone={sc.reviewStatus === "cleared" ? "green" : "red"}>{sc.reviewStatus}</Badge><div className="text-xs text-slate-500">{sc.reviewNote}</div></>}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Card>
        {has("consent.view") && (
          <Card title="Consent register">
            <p className="text-sm">Every consent with its purpose, dates and the fingerprint of the text the borrower agreed to. <a className="text-blue-700 underline" href="/api/compliance/consents">Download the register (CSV)</a></p>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
