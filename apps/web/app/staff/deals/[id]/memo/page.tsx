import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DECLINE_REASONS, DomainError, STATE_LABELS, fillText, memoView, renderMemo, type DealState, type Deviation, type Figure, type Section } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, btnDangerCls, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { transitionAction } from "../../actions";
import { openCommitteeAction, saveMemoAction, voteAction } from "./actions";

export default async function MemoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { id } = await params;
  const { format = "arranger_standard" } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const m = await memoView(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const hidden = <input type="hidden" name="dealId" value={id} />;
  const latest = m.latest;
  const sections = (latest?.sections as Section[] | undefined) ?? m.templates;
  const figs = latest ? (latest.figures as Figure[]) : m.figures;
  const memoDeviations = latest ? (latest.deviations as Deviation[]) : m.deviations;
  const verification = latest?.verification as { ok: boolean; problems: string[] } | undefined;
  const inApproval = m.state === "in_approval";
  const myVote = m.votes.find((v) => v.v.voterId === s.principal.userId);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm">
          <Link className="text-blue-700 underline" href={`/staff/deals/${id}`}>Back to {m.deal.code}</Link> · <Link className="text-blue-700 underline" href={`/staff/deals/${id}/underwriting`}>Underwriting</Link>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1>{m.deal.code} · credit memo</h1>
          <Badge tone="blue">{STATE_LABELS[m.state as DealState] ?? m.state}</Badge>
        </div>

        <Card title="Where the memo stands">
          {!latest && <p className="text-sm text-slate-600">No memo saved yet. The analyst writes it below; the deal cannot go to approval without a verified memo.</p>}
          {latest && (
            <div className="space-y-2 text-sm">
              <p>
                Version {latest.versionNo}, saved {fmtDate(latest.createdAt)} by {m.versions[0]?.by ?? "—"}.{" "}
                {latest.verified ? <Badge tone="green">Numbers verified</Badge> : <Badge tone="red">Not verified</Badge>}{" "}
                {m.changes.length > 0 && <Badge tone="amber">Data changed since</Badge>}
              </p>
              {verification && !verification.ok && <Alert tone="error">The number check found: {verification.problems.join("; ")}</Alert>}
              {m.changes.length > 0 && (
                <Alert tone="warn">
                  The deal&apos;s data changed after this version was written, so it cannot go to approval or be approved until it is saved again: {m.changes.map((c) => `${c.label} ${c.was} → ${c.now}`).join("; ")}.
                </Alert>
              )}
            </div>
          )}
        </Card>

        {m.schedule && (
          <Card title={`Repayment schedule · equal monthly principal over ${m.schedule.tenorMonths} months at ${m.schedule.rateBps / 100}%`}>
            <table className="w-full text-sm" data-testid="schedule">
              <thead><tr className="text-left text-slate-500"><th>Year</th><th>Principal</th><th>Interest</th><th>Outstanding at year end</th></tr></thead>
              <tbody>{m.schedule.years.map((y) => <tr key={y.year} className="border-t border-slate-100"><td>{y.year}</td><td>{fmtPaise(y.principalPaise)}</td><td>{fmtPaise(y.interestPaise)}</td><td>{fmtPaise(y.closingPaise)}</td></tr>)}</tbody>
            </table>
            <p className="mt-1 text-xs text-slate-500">Interest uses the underwriting rate assumption in Configuration; each lender&apos;s own rate is on the term sheet.</p>
          </Card>
        )}

        <Card title={`Deviations from credit policy (${memoDeviations.length})`}>
          {memoDeviations.length === 0 ? <p className="text-sm text-slate-600">None. The deal is inside credit policy.</p> : (
            <ul className="list-disc pl-5 text-sm" data-testid="deviations">{memoDeviations.map((d) => <li key={d.key}>{d.text}</li>)}</ul>
          )}
          <p className="mt-2 text-xs text-slate-500">Policy: DSCR at least {m.policy.min_dscr}x, debt to EBITDA at most {m.policy.max_debt_to_ebitda}x, security cover at least {m.policy.min_security_cover}x, bureau score at least {m.policy.min_bureau_score}, {m.policy.min_vintage_years} years in business, pillar average at least {m.policy.min_pillar_average}. Whoever approves must acknowledge each deviation.</p>
        </Card>

        {latest && (
          <Card title="Memo" actions={
            <div className="flex gap-2 text-xs">{Object.entries(m.formats).map(([k, label]) => <Link key={k} href={`?format=${k}`} className={k === format ? "font-semibold" : "text-blue-700 underline"}>{label}</Link>)}</div>
          }>
            <div className="space-y-3 text-sm">
              {renderMemo(latest, format).map((sec) => (
                <section key={sec.key}>
                  <h3 className="font-semibold">{sec.title}</h3>
                  <p className="whitespace-pre-wrap">{sec.filled}</p>
                </section>
              ))}
            </div>
          </Card>
        )}

        {inApproval && (
          <Card title="Decision">
            {m.committee ? (
              <div className="space-y-3 text-sm">
                <p>{fmtPaise(m.deal.amountPaise)} is above the committee threshold, so the credit committee decides by vote.</p>
                {!m.meeting || m.meeting.status !== "open" ? (
                  m.canVote ? (
                    <ActionForm action={openCommitteeAction} submit="Open a committee meeting">{hidden}</ActionForm>
                  ) : <p className="text-slate-600">A committee member or the credit head opens the meeting.</p>
                ) : (
                  <>
                    <p>Meeting open: {m.votes.length} of {m.meeting.quorum} votes cast; {m.meeting.approvalsNeeded} approvals needed.</p>
                    <ul className="list-disc pl-5">{m.votes.map((v) => <li key={v.v.id}>{v.by}: {v.v.vote}{v.v.note ? ` (${v.v.note})` : ""}</li>)}</ul>
                    {m.canVote && !myVote && (
                      <ActionForm action={voteAction} submit="Cast my vote" className="space-y-2">
                        {hidden}
                        <input type="hidden" name="meetingId" value={m.meeting.id} />
                        <Field label="Your vote">
                          <select name="vote" className={inputCls} defaultValue="approve"><option value="approve">Approve</option><option value="decline">Decline</option><option value="abstain">Abstain</option></select>
                        </Field>
                        {memoDeviations.length > 0 && <label className="flex items-start gap-2"><input type="checkbox" name="acknowledgeDeviations" className="mt-1" /><span>I acknowledge the {memoDeviations.length} deviation(s) listed above</span></label>}
                        <Field label="Note (optional)"><textarea name="note" rows={2} className={inputCls} /></Field>
                      </ActionForm>
                    )}
                    {myVote && <p className="text-slate-600">You voted {myVote.v.vote}.</p>}
                  </>
                )}
              </div>
            ) : m.canApprove ? (
              <div className="grid gap-3 md:grid-cols-3">
                <ActionForm action={transitionAction} submit="Approve" className="space-y-2 rounded border border-slate-200 p-3">
                  {hidden}
                  <input type="hidden" name="to" value="approved" />
                  {memoDeviations.length > 0 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="acknowledgeDeviations" className="mt-1" /><span>I acknowledge the {memoDeviations.length} deviation(s) listed above</span></label>}
                  <Field label="Note for the record (optional)"><textarea name="reason" rows={2} className={inputCls} /></Field>
                </ActionForm>
                <ActionForm action={transitionAction} submit="Send back to the analyst" submitClassName={btnSecondaryCls} className="space-y-2 rounded border border-slate-200 p-3">
                  {hidden}
                  <input type="hidden" name="to" value="memo_draft" />
                  <Field label="What needs to change (required)"><textarea name="reason" rows={2} required minLength={5} className={inputCls} /></Field>
                </ActionForm>
                <ActionForm action={transitionAction} submit="Decline" submitClassName={btnDangerCls} confirm="Decline: are you sure? This ends the deal and tells the borrower." className="space-y-2 rounded border border-slate-200 p-3">
                  {hidden}
                  <input type="hidden" name="to" value="declined" />
                  <Field label="Reason (required, kept internal)"><textarea name="reason" rows={2} required minLength={5} className={inputCls} /></Field>
                  <Field label="Reason the borrower is told"><select name="declineCategory" className={inputCls}>{Object.entries(DECLINE_REASONS).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}</select></Field>
                  <Field label="Borrower may apply again from" hint="Leave empty for the default"><input type="date" name="revisitOn" className={inputCls} /></Field>
                </ActionForm>
              </div>
            ) : (
              <p className="text-sm text-slate-600">{m.approveRefusal ?? "Your role does not decide on credit."}</p>
            )}
          </Card>
        )}

        {m.decisions.length > 0 && (
          <Card title="Decisions">
            <table>
              <thead><tr><th>When</th><th>Decision</th><th>By</th><th>Memo</th><th>Revisit from</th><th>Approved memo</th></tr></thead>
              <tbody>
                {m.decisions.map((d) => (
                  <tr key={d.d.id}>
                    <td>{fmtDate(d.d.decidedAt)}</td>
                    <td>{d.d.decision === "approve" ? "Approved" : d.d.decision === "decline" ? "Declined" : "Sent back"}{d.d.via === "committee" ? " (committee)" : ""}</td>
                    <td>{d.by}</td>
                    <td>v{m.versions.find((v) => v.v.id === d.d.memoVersionId)?.v.versionNo ?? "?"}</td>
                    <td>{d.d.revisitOn ?? "—"}</td>
                    <td>{d.d.pdfAttachmentId ? <a className="text-blue-700 underline" href={`/api/attachments/${d.d.pdfAttachmentId}`}>PDF</a> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        {m.canPrepare && (
          <Card title={latest ? `Write version ${latest.versionNo + 1}` : "Write the memo"}>
            <p className="mb-3 text-sm text-slate-600">
              Refer to figures with tokens like {"{{dscr_with_proposed}}"}; they are filled from the deal&apos;s data when you save. A number typed by hand must equal one of the figures, or the memo is not verified.
            </p>
            <ActionForm action={saveMemoAction} submit="Save and check" className="space-y-3">
              {hidden}
              <input type="hidden" name="keys" value={sections.map((x) => x.key).join(",")} />
              {sections.map((sec) => (
                <div key={sec.key}>
                  <input type="hidden" name={`title_${sec.key}`} value={sec.title} />
                  <Field label={sec.title}><textarea name={`text_${sec.key}`} rows={3} defaultValue={sec.text} className={inputCls} /></Field>
                </div>
              ))}
            </ActionForm>
          </Card>
        )}

        <Card title="Figures from the deal's data now">
          <table>
            <thead><tr><th>Token</th><th>Figure</th><th>Value</th><th>Source</th></tr></thead>
            <tbody>{m.figures.map((f) => <tr key={f.key}><td><code>{`{{${f.key}}}`}</code></td><td>{f.label}</td><td>{f.display}</td><td className="text-xs text-slate-500">{f.source}</td></tr>)}</tbody>
          </table>
          {latest && <p className="mt-2 text-xs text-slate-500">Version {latest.versionNo} was written on figures with fingerprint {latest.figuresSha256.slice(0, 12)}, when DSCR with the loan was {fillText("{{dscr_with_proposed}}", figs)}.</p>}
        </Card>

        {m.versions.length > 1 && (
          <Card title="Earlier versions">
            <ul className="text-sm">{m.versions.slice(1).map((v) => <li key={v.v.id}>Version {v.v.versionNo}, {fmtDate(v.v.createdAt)} by {v.by}: {v.v.verified ? "verified" : "not verified"}</li>)}</ul>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
