import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DomainError, roomStaffView, STATE_LABELS, termsChangeView, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, btnDangerCls, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { allocateAction, approveTermsAction, dropAction, matchAction, releaseAction, shareAction, shortlistAction, teaserAction, termSheetAction } from "./actions";

const STATUS: Record<string, string> = {
  shortlisted: "Waiting for the borrower",
  borrower_approved: "Borrower approved",
  borrower_excluded: "Borrower excluded",
  teaser_sent: "Teaser and NDA sent",
  nda_signed: "In the deal room",
  declined: "Declined",
  dropped: "Dropped",
};
type Result = { lenderId: string; lenderName: string; result: string; score: number | null; reasons: { part: string; points: number; max: number; text: string }[]; hard: { text: string }[]; soft: { text: string }[]; alreadyOnDeal: boolean };

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const r = await roomStaffView(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const canMatch = hasPermissionInActiveOrg(s.principal, "matching.manage");
  const canRoom = hasPermissionInActiveOrg(s.principal, "deal_room.manage");
  const terms = await termsChangeView(s.ctx, id);
  const canApproveCredit = hasPermissionInActiveOrg(s.principal, "memo.approve");
  const hidden = <input type="hidden" name="dealId" value={id} />;
  const results = (r.run?.results ?? []) as Result[];
  const onDeal = new Set(r.list.map((l) => l.dl.lenderId));
  const pickable = results.filter((x) => x.result !== "hard_fail" && !onDeal.has(x.lenderId));
  const approvedWaiting = r.list.filter((l) => l.dl.status === "borrower_approved").length;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link className="text-blue-700 underline" href={`/staff/deals/${id}`}>Back to {r.deal.code}</Link> · <Link className="text-blue-700 underline" href={`/staff/deals/${id}/memo`}>Credit memo</Link></p>
        <div className="flex flex-wrap items-center gap-3">
          <h1>{r.deal.code} · matching and deal room</h1>
          <Badge tone="blue">{STATE_LABELS[r.state as DealState] ?? r.state}</Badge>
        </div>
        <Card>
          <dl className="grid gap-2 text-sm md:grid-cols-4">
            <div><dt className="text-slate-500">Loan</dt><dd>{fmtPaise(r.deal.amountPaise)}</dd></div>
            <div><dt className="text-slate-500">Firm commitments</dt><dd>{fmtPaise(r.firmPaise)}</dd></div>
            <div><dt className="text-slate-500">Allocated</dt><dd>{fmtPaise(r.allocatedPaise)}</dd></div>
            <div><dt className="text-slate-500">Shortfall</dt><dd>{r.shortfallPaise > 0n ? fmtPaise(r.shortfallPaise) : "None"}</dd></div>
          </dl>
        </Card>
        {!r.approvedMemo && <Alert tone="warn">Matching starts once credit approves the memo.</Alert>}

        <Card title="Matching">
          {canMatch && r.approvedMemo && <ActionForm action={matchAction} submit={r.run ? "Run matching again" : "Run matching"} submitClassName={btnSecondaryCls}>{hidden}</ActionForm>}
          {r.run && (
            <>
              <p className="mt-2 text-xs text-slate-500">Round {r.run.round}, run {fmtDate(r.run.ranAt)}. Lenders failing a hard limit are ruled out and can never be added.</p>
              <table className="mt-2">
                <thead><tr><th>Lender</th><th>Result</th><th>Fit</th><th>Why</th></tr></thead>
                <tbody>
                  {results.map((x) => (
                    <tr key={x.lenderId}>
                      <td>{x.lenderName}</td>
                      <td>{x.result === "hard_fail" ? <Badge tone="red">Ruled out</Badge> : x.result === "soft_gaps" ? <Badge tone="amber">Eligible with gaps</Badge> : <Badge tone="green">Eligible</Badge>}</td>
                      <td>{x.score ?? "—"}</td>
                      <td className="text-xs">
                        {x.result === "hard_fail" ? x.hard.map((h) => h.text).join("; ") : x.reasons.map((p) => `${p.text} (${p.points}/${p.max})`).join("; ")}
                        {x.soft.length > 0 && x.result !== "hard_fail" && <div className="text-amber-700">Gaps: {x.soft.map((g) => g.text).join("; ")}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {canMatch && pickable.length > 0 && (
                <ActionForm action={shortlistAction} submit="Propose to the borrower" className="mt-3 space-y-1">
                  {hidden}
                  {pickable.map((x) => <label key={x.lenderId} className="flex gap-2 text-sm"><input type="checkbox" name="lenderId" value={x.lenderId} defaultChecked={x.result === "eligible"} />{x.lenderName} (fit {x.score})</label>)}
                </ActionForm>
              )}
            </>
          )}
        </Card>

        <Card title="Lenders on this deal">
          {r.list.length === 0 ? <p className="text-sm text-slate-600">None yet.</p> : (
            <table>
              <thead><tr><th>Round</th><th>Lender</th><th>Status</th><th>NDA</th><th></th></tr></thead>
              <tbody>
                {r.list.map((l) => (
                  <tr key={l.dl.id}>
                    <td>{l.dl.round}</td>
                    <td>{l.name}</td>
                    <td>{STATUS[l.dl.status] ?? l.dl.status}{l.dl.borrowerNote ? ` (${l.dl.borrowerNote})` : ""}{l.dl.declinedReason ? `: ${l.dl.declinedReason}` : ""}</td>
                    <td className="text-xs">{l.dl.ndaSignedAt ? `${l.dl.ndaSignedName}, ${fmtDate(l.dl.ndaSignedAt)}` : "—"}</td>
                    <td>
                      {canRoom && ["teaser_sent", "nda_signed"].includes(l.dl.status) && (
                        <ActionForm action={dropAction} submit="Drop" submitClassName={btnDangerCls} className="flex gap-2">
                          {hidden}
                          <input type="hidden" name="dealLenderId" value={l.dl.id} />
                          <input name="reason" placeholder="Reason" required minLength={5} className={`${inputCls} w-40`} />
                        </ActionForm>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {canRoom && approvedWaiting > 0 && <div className="mt-3"><ActionForm action={teaserAction} submit={`Send the teaser and NDA to ${approvedWaiting} approved lender(s)`}>{hidden}</ActionForm></div>}
        </Card>

        <Card title="Deal room contents">
          {r.items.length === 0 ? <p className="text-sm text-slate-600">Nothing shared yet.</p> : <ul className="list-disc pl-5 text-sm">{r.items.map((i) => <li key={i.id}>{i.title}{i.filename ? ` (${i.filename})` : ""}, {fmtDate(i.sharedAt)}</li>)}</ul>}
          {canRoom && (
            <ActionForm action={shareAction} submit="Share" className="mt-3 flex flex-wrap items-end gap-2">
              {hidden}
              <Field label="Share in the room">
                <select name="what" className={inputCls}>
                  {r.approvedMemo && <option value="memo">Information memorandum from the approved memo (watermarked per lender)</option>}
                  {r.documents.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                </select>
              </Field>
            </ActionForm>
          )}
        </Card>

        <Card title="Questions and answers">
          {r.questions.length === 0 ? <p className="text-sm text-slate-600">No questions yet.</p> : (
            <ul className="space-y-2 text-sm">
              {r.questions.map((q) => (
                <li key={q.q.id} className="rounded border border-slate-200 p-2">
                  <p><strong>{q.org}</strong> asked: {q.q.question}</p>
                  <p className="text-slate-600">{q.q.answer ? `Borrower: ${q.q.answer}` : "Waiting for the borrower."} {q.q.status === "released" && <Badge tone="green">Shared with every lender</Badge>}</p>
                  {canRoom && q.q.status === "answered" && <ActionForm action={releaseAction} submit="Release to every lender" submitClassName={btnSecondaryCls}>{hidden}<input type="hidden" name="questionId" value={q.q.id} /></ActionForm>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Commitments and allocation">
          {r.commitments.length === 0 ? <p className="text-sm text-slate-600">No commitments yet.</p> : (
            <ActionForm action={allocateAction} submit="Save allocation" className="space-y-2">
              {hidden}
              <table>
                <thead><tr><th>Lender</th><th>Status</th><th>Amount</th><th>Rate</th><th>Tenor</th><th>Conditions</th><th>Allocate (₹)</th></tr></thead>
                <tbody>
                  {r.commitments.map((c) => (
                    <tr key={c.c.id}>
                      <td>{c.name}</td><td>{c.c.status}</td><td>{fmtPaise(c.c.amountPaise)}</td><td>{c.c.rateBps / 100}%</td><td>{c.c.tenorMonths} months</td><td className="text-xs">{c.c.conditions ?? "—"}</td>
                      <td>{canMatch && c.c.status === "firm" ? <input name={`alloc_${c.c.id}`} defaultValue={c.c.allocatedPaise != null ? String(c.c.allocatedPaise / 100n) : ""} className={`${inputCls} w-36`} /> : fmtPaise(c.c.allocatedPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ActionForm>
          )}
          {terms.drift.length > 0 && (
            <div className="mt-3" data-testid="terms-drift">
              <Alert tone={terms.signedOff ? "success" : "warn"}>
                Credit approved a {terms.approvedTenor}-month tenor. {terms.drift.map((a) => `${a.lender}: ${a.tenorMonths} months`).join("; ")}.{" "}
                {terms.signedOff ? `Signed off by credit ${fmtDate(terms.signedOffAt)}.` : "The term sheet waits for a credit approver to sign off the changed terms."}
              </Alert>
              {!terms.signedOff && canApproveCredit && (
                <ActionForm action={approveTermsAction} submit="Sign off the changed terms" className="mt-2 space-y-2">
                  {hidden}
                  <Field label="Why the changed terms are acceptable"><textarea name="note" rows={2} required minLength={10} className={inputCls} /></Field>
                </ActionForm>
              )}
            </div>
          )}
          {canRoom && r.allocatedPaise === r.deal.amountPaise && <div className="mt-3"><ActionForm action={termSheetAction} submit="Issue the term sheet">{hidden}</ActionForm></div>}
          {r.termSheets.map((t) => (
            <div key={t.id} className="mt-3 rounded border border-slate-200 p-3 text-sm">
              <p className="font-medium">Version {t.versionNo}: {t.status === "accepted" ? `accepted by ${t.acceptedName}, ${fmtDate(t.acceptedAt)}` : t.status}</p>
              <pre className="mt-1 whitespace-pre-wrap text-xs">{t.body}</pre>
            </div>
          ))}
        </Card>

        <Card title="Views and downloads (non-circumvention log)">
          {r.views.length === 0 ? <p className="text-sm text-slate-600">No lender has opened the room yet.</p> : (
            <table>
              <thead><tr><th>When</th><th>Lender</th><th>User</th><th>What</th></tr></thead>
              <tbody>{r.views.map((v) => <tr key={v.v.id}><td>{fmtDate(v.v.at)}</td><td>{v.org}</td><td>{v.who}</td><td>{v.v.action === "open_room" ? "Opened the room" : `Downloaded ${r.items.find((i) => i.id === v.v.itemId)?.title ?? "a file"}`}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
