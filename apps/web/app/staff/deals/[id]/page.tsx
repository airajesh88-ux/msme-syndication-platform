import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DECLINE_REASONS, DomainError, STATE_LABELS, borrowerOnboarding, dealDocuments, getDeal, listDealMandates, listRelationshipManagers, taskTargets, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, btnDangerCls, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { addTaskAction, changeOwnerAction, pullAction, reviewDocAction, sendMandateAction, transitionAction } from "../actions";
import { docStatus } from "../../../borrower/documents/status";
import { stateTone } from "../state-tone";

export default async function DealPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await getDeal(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const canOverride = hasPermissionInActiveOrg(s.principal, "workflow.override");
  const canAssign = hasPermissionInActiveOrg(s.principal, "task.assign");
  const [targets, mandates] = await Promise.all([canAssign ? taskTargets(s.ctx, id) : Promise.resolve([]), listDealMandates(s.ctx, id)]);
  const canSendMandate = hasPermissionInActiveOrg(s.principal, "deal.create");
  const canReassign = hasPermissionInActiveOrg(s.principal, "deal.reassign");
  const rms = canReassign ? await listRelationshipManagers(s.ctx) : [];
  const ONBOARDING_ON = ["onboarding", "analysis", "diligence", "memo_draft", "in_approval", "approved", "outreach", "lender_review", "term_sheet_signed", "closing"];
  const showOnboarding = ONBOARDING_ON.includes(d.wf.state) && hasPermissionInActiveOrg(s.principal, "borrower.view");
  const showMemo = ["analysis", "diligence", "memo_draft", "in_approval", "approved", "outreach", "lender_review", "term_sheet_signed", "closing", "disbursed", "monitoring", "renewal_due", "declined"].includes(d.wf.state);
  const [ob, docs] = showOnboarding ? await Promise.all([borrowerOnboarding(s.ctx, d.deal.borrowerOrgId), dealDocuments(s.ctx, d.deal.id)]) : [null, null];
  const canPull = hasPermissionInActiveOrg(s.principal, "data.pull");
  const canReview = hasPermissionInActiveOrg(s.principal, "document.review");
  const activeConsent = (purpose: string, personId?: string) => ob?.consents.find((c) => c.purpose === purpose && c.status === "active" && new Date(c.expiresAt) > new Date() && (personId ? c.subjectPersonId === personId : !c.subjectPersonId));
  const state = d.wf.state as DealState;
  const usable = d.moves.filter((m) => m.allowed);
  const refused = d.moves.filter((m) => !m.allowed);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link className="text-blue-700 underline" href="/staff/deals">All deals</Link></p>
        <div className="flex flex-wrap items-center gap-3">
          <h1>{d.deal.code} · {d.deal.name}</h1>
          <Badge tone={stateTone(state)}>{STATE_LABELS[state] ?? state}</Badge>
          {showOnboarding && <Link className="text-sm text-blue-700 underline" href={`/staff/deals/${d.deal.id}/data`}>Data and cross-checks</Link>}
          {showOnboarding && <Link className="text-sm text-blue-700 underline" href={`/staff/deals/${d.deal.id}/underwriting`}>Underwriting</Link>}
          {["approved", "outreach", "lender_review", "term_sheet_signed", "closing", "disbursed", "monitoring", "renewal_due", "dropped_by_lenders"].includes(d.wf.state) && <Link className="text-sm text-blue-700 underline" href={`/staff/deals/${d.deal.id}/room`}>Matching and deal room</Link>}
          {["term_sheet_signed", "closing", "disbursed", "monitoring", "renewal_due", "closed"].includes(d.wf.state) && <Link className="text-sm text-blue-700 underline" href={`/staff/deals/${d.deal.id}/closing`}>Closing and fees</Link>}
          {["disbursed", "monitoring", "renewal_due"].includes(d.wf.state) && <Link className="text-sm text-blue-700 underline" href={`/staff/deals/${d.deal.id}/monitoring`}>Monitoring</Link>}
          {showMemo && <Link className="text-sm text-blue-700 underline" href={`/staff/deals/${d.deal.id}/memo`}>Credit memo</Link>}
        </div>
        <Card>
          <dl className="grid gap-2 text-sm md:grid-cols-4">
            <div><dt className="text-slate-500">Borrower</dt><dd>{d.borrower}</dd></div>
            <div><dt className="text-slate-500">Amount</dt><dd>{fmtPaise(d.deal.amountPaise)} · {d.deal.loanType}</dd></div>
            <div><dt className="text-slate-500">Owner</dt><dd>{d.owner}</dd></div>
            <div><dt className="text-slate-500">In this stage since</dt><dd>{fmtDate(d.wf.stateEnteredAt)}</dd></div>
          </dl>
          {canReassign && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-blue-700">Change relationship manager</summary>
              <ActionForm action={changeOwnerAction} submit="Change" submitClassName={btnSecondaryCls} className="mt-2 grid gap-2 md:grid-cols-3">
                <input type="hidden" name="dealId" value={d.deal.id} />
                <Field label="New relationship manager"><select name="toUserId" className={inputCls} required>{rms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
                <Field label="Reason"><input name="reason" className={inputCls} required minLength={5} /></Field>
              </ActionForm>
            </details>
          )}
        </Card>

        <Card title="Move this deal">
          {d.blocking.length > 0 && (
            <Alert tone="warn">
              This stage waits for: {d.blocking.map((b) => b.title).join("; ")}.
              {canOverride ? " You can override with a written reason; overrides are counted and reviewed." : ""}
            </Alert>
          )}
          {usable.length === 0 && <p className="text-sm text-slate-600">{d.moves.length === 0 ? "This deal is closed." : "Your role cannot move this deal from this stage."}</p>}
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {usable.map((m) => (
              <div key={m.to} className="rounded border border-slate-200 p-3">
                <ActionForm action={transitionAction} submit={m.label} submitClassName={m.kind === "exit" ? btnDangerCls : undefined} confirm={m.kind === "exit" ? `${m.label}: are you sure? This ends the deal.` : undefined}>
                  <input type="hidden" name="dealId" value={d.deal.id} />
                  <input type="hidden" name="to" value={m.to} />
                  <p className="text-sm">To <strong>{STATE_LABELS[m.to]}</strong>{m.needsStepUp ? " (asks for your second factor)" : ""}</p>
                  <Field label={m.reasonRequired ? "Reason (required)" : "Note (optional)"}>
                    <textarea name="reason" rows={2} required={m.reasonRequired} minLength={m.reasonRequired ? 5 : undefined} className={inputCls} />
                  </Field>
                  {m.to === "approved" && (
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" name="acknowledgeDeviations" className="mt-1" />
                      <span>I have read the memo and its deviations from credit policy (<Link className="text-blue-700 underline" href={`/staff/deals/${d.deal.id}/memo`}>open the memo</Link>)</span>
                    </label>
                  )}
                  {m.to === "declined" && (
                    <Field label="Reason the borrower is told"><select name="declineCategory" className={inputCls}>{Object.entries(DECLINE_REASONS).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}</select></Field>
                  )}
                  {m.to === "declined" && d.wf.state === "in_approval" && (
                    <Field label="Borrower may apply again from" hint="Leave empty for the default in credit policy"><input type="date" name="revisitOn" className={inputCls} /></Field>
                  )}
                  {m.guarded && d.blocking.length > 0 && canOverride && (
                    <Field label="Override reason" hint="Needed only to move on before the tasks above are done">
                      <textarea name="overrideReason" rows={2} className={inputCls} />
                    </Field>
                  )}
                </ActionForm>
              </div>
            ))}
          </div>
          {refused.length > 0 && (
            <ul className="mt-3 list-disc pl-5 text-xs text-slate-500">
              {refused.map((m) => <li key={m.to}>{m.label} ({STATE_LABELS[m.to]}): {m.refusal}</li>)}
            </ul>
          )}
        </Card>

        {(d.wf.state === "qualified" || mandates.length > 0) && (
          <Card title="Mandate letter">
            {mandates.length === 0 && <p className="text-sm text-slate-600">No letter sent yet. The deal cannot move to Mandated until the borrower signs one.</p>}
            <ul className="space-y-2 text-sm">
              {mandates.map((m) => (
                <li key={m.id}>
                  Version {m.docVersion} · fee {fmtPaise(m.feePaise)} plus GST ·{" "}
                  {m.status === "signed" ? <Badge tone="green">signed by {m.signedName} on {fmtDate(m.signedAt)}</Badge> : m.status === "sent" ? <Badge tone="amber">waiting for the borrower</Badge> : <Badge>replaced</Badge>}
                  <details className="mt-1"><summary className="cursor-pointer text-xs text-blue-700">Show the letter</summary><pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs">{m.body}</pre></details>
                </li>
              ))}
            </ul>
            {d.wf.state === "qualified" && canSendMandate && !mandates.some((m) => m.status === "signed") && (
              <div className="mt-3">
                <ActionForm action={sendMandateAction} submit={mandates.some((m) => m.status === "sent") ? "Send a new version" : "Send mandate letter"} submitClassName={btnSecondaryCls}>
                  <input type="hidden" name="dealId" value={d.deal.id} />
                  <p className="text-xs text-slate-500">The letter is generated from this deal and the approved fee schedule, and the borrower's admin gets a task to sign it.</p>
                </ActionForm>
              </div>
            )}
          </Card>
        )}

        {ob && docs && (
          <Card title="Borrower onboarding">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold">Identity checks</h3>
                {!ob.profile ? <p className="text-sm text-slate-600">The borrower has not entered its company record yet.</p> : (
                  <ul className="mt-1 space-y-2 text-sm">
                    <li>
                      {ob.profile.legalName} · PAN ending {ob.profile.panLast4 ?? "—"} · KYB <Badge tone={ob.profile.kybStatus === "verified" ? "green" : ob.profile.kybStatus === "not_started" ? "slate" : "amber"}>{ob.profile.kybStatus.replace("_", " ")}</Badge>
                      {canPull && ob.profile.kybStatus !== "verified" && (
                        <ActionForm action={pullAction} submit="Run KYB check" submitClassName={btnSecondaryCls} className="mt-1"><input type="hidden" name="dealId" value={d.deal.id} /><input type="hidden" name="kind" value="kyc_company" /><input type="hidden" name="target" value={d.deal.borrowerOrgId} /></ActionForm>
                      )}
                    </li>
                    {ob.people.map((p) => (
                      <li key={p.id}>
                        {p.fullName} ({[p.isPromoter && "promoter", p.isDirector && "director", p.isGuarantor && "guarantor"].filter(Boolean).join(", ")}) · KYC <Badge tone={p.kycStatus === "verified" ? "green" : p.kycStatus === "not_started" ? "slate" : "amber"}>{p.kycStatus.replace("_", " ")}</Badge>
                        {canPull && (
                          <div className="mt-1 flex flex-wrap gap-2">
                            {p.kycStatus !== "verified" && <ActionForm action={pullAction} submit="Run KYC" submitClassName={btnSecondaryCls}><input type="hidden" name="dealId" value={d.deal.id} /><input type="hidden" name="kind" value="kyc_person" /><input type="hidden" name="target" value={p.id} /></ActionForm>}
                            {(p.isGuarantor || p.isPromoter) && <ActionForm action={pullAction} submit={activeConsent("bureau_pull", p.id) ? "Bureau check" : "Bureau check (no consent yet)"} submitClassName={btnSecondaryCls}><input type="hidden" name="dealId" value={d.deal.id} /><input type="hidden" name="kind" value="bureau" /><input type="hidden" name="target" value={p.id} /></ActionForm>}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <h3 className="mt-3 text-sm font-semibold">Consents</h3>
                <ul className="text-xs">
                  {["kyc_verification", "gst_pull", "bank_statement_analysis", "share_with_lenders"].map((k) => {
                    const c = activeConsent(k);
                    return <li key={k}>{k.replace(/_/g, " ")}: {c ? `given, until ${fmtDate(c.expiresAt)}` : "not given"}</li>;
                  })}
                </ul>
                {canPull && ob.profile?.gstin && <ActionForm action={pullAction} submit="Fetch GST data" submitClassName={btnSecondaryCls} className="mt-2"><input type="hidden" name="dealId" value={d.deal.id} /><input type="hidden" name="kind" value="gst" /><input type="hidden" name="target" value={d.deal.borrowerOrgId} /></ActionForm>}
              </div>
              <div>
                <h3 className="text-sm font-semibold">Documents ({docs.rows.filter((r) => r.done).length} of {docs.rows.length} accepted{docs.complete ? ", all required done" : ""})</h3>
                <ul className="mt-1 space-y-2 text-sm">
                  {docs.rows.map((r) => {
                    const st = docStatus(r);
                    const flags = (r.current?.tamperFlags ?? []) as { code: string; detail: string; severity: string }[];
                    return (
                      <li key={r.item.key}>
                        {r.item.title}{!r.item.required && " (optional)"} <Badge tone={st.tone}>{st.label}</Badge>
                        {r.current && <div className="text-xs text-slate-500">v{r.current.docVersion} {r.current.filename}{r.current.scanStatus === "clean" && <> · <a className="text-blue-700 underline" href={`/api/documents/${r.current.id}`}>open</a></>} · SHA-256 {r.current.sha256.slice(0, 12)}…</div>}
                        {flags.length > 0 && <ul className="text-xs text-amber-800">{flags.map((f) => <li key={f.code}>Check: {f.detail}</li>)}</ul>}
                        {canReview && r.doc && r.current?.scanStatus === "clean" && r.doc.reviewStatus === "pending" && (
                          <div className="mt-1 flex flex-wrap gap-2">
                            <ActionForm action={reviewDocAction} submit="Accept" submitClassName={btnSecondaryCls}><input type="hidden" name="dealId" value={d.deal.id} /><input type="hidden" name="documentId" value={r.doc.id} /><input type="hidden" name="decision" value="accepted" /></ActionForm>
                            <ActionForm action={reviewDocAction} submit="Send back" submitClassName={btnSecondaryCls} className="flex gap-1"><input type="hidden" name="dealId" value={d.deal.id} /><input type="hidden" name="documentId" value={r.doc.id} /><input type="hidden" name="decision" value="rejected" /><input name="note" required minLength={5} placeholder="What to fix" aria-label="What to fix" className={`${inputCls} w-40`} /></ActionForm>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </Card>
        )}

        <Card title="Tasks">
          <table>
            <thead><tr><th>Task</th><th>Stage</th><th>For</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>
              {d.tasks.map(({ task, timer, org, assigneeName }) => (
                <tr key={task.id}>
                  <td>{task.title}{task.required && <span className="ml-1 text-xs text-slate-500">(required)</span>}{task.completionNote && task.status !== "open" && <div className="text-xs text-slate-500">{task.completionNote}</div>}</td>
                  <td className="text-xs">{task.workflowState ? STATE_LABELS[task.workflowState as DealState] : "—"}</td>
                  <td className="text-xs">{org}<div>{assigneeName ?? task.assigneeRole.replace(/_/g, " ")}</div></td>
                  <td className="text-xs">{fmtDate(timer?.dueAt ?? task.dueAt)}{timer?.escalatedToRole && <div><Badge tone="amber">escalated to {timer.escalatedToRole.replace(/_/g, " ")}</Badge></div>}</td>
                  <td>
                    {task.status === "open" ? (task.dueAt < new Date() || (timer?.breachCount ?? 0) > 0 ? <Badge tone="red">overdue</Badge> : <Badge tone="blue">open</Badge>) : task.status === "done" ? <Badge tone="green">done</Badge> : <Badge>cancelled</Badge>}
                    {timer?.status === "breached" && <div><Badge tone="red">missed twice</Badge></div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        {canAssign && state !== "closed" && !["declined", "withdrawn", "dropped_by_lenders"].includes(state) && (
          <Card title="Add a task">
            <ActionForm action={addTaskAction} submit="Add task" submitClassName={btnSecondaryCls} className="grid gap-3 md:grid-cols-2">
              <input type="hidden" name="dealId" value={d.deal.id} />
              <Field label="Task"><input name="title" required minLength={3} className={inputCls} /></Field>
              <Field label="Who does it">
                <select name="target" required className={inputCls}>
                  {targets.flatMap((o) => o.roles.map((r) => <option key={`${o.id}|${r.key}`} value={`${o.id}|${r.key}`}>{o.name}: {r.name}</option>))}
                </select>
              </Field>
              <Field label="Due in (hours)"><input name="dueHours" type="number" min={1} max={2160} defaultValue={48} className={inputCls} /></Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="required" /> The stage waits for this task</label>
              <Field label="Details (optional)"><textarea name="description" rows={2} className={inputCls} /></Field>
            </ActionForm>
          </Card>
        )}

        <Card title="History">
          <ul className="space-y-2 text-sm">
            {d.history.map(({ t, actorName }) => (
              <li key={t.id}>
                <span className="text-slate-500">{fmtDate(t.occurredAt)}</span> · {t.fromState ? `${STATE_LABELS[t.fromState as DealState]} → ` : ""}{STATE_LABELS[t.toState as DealState]} by {actorName ?? "system"}
                {t.reason && <div className="text-xs text-slate-600">Reason: {t.reason}</div>}
                {t.overrideReason && <div className="text-xs text-amber-800">Override: {t.overrideReason}</div>}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </AppShell>
  );
}
