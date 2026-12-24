import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { borrowerDealRoom } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { acceptAction, answerAction, decideAction } from "./actions";
import { KfsPanel } from "./kfs-panel";

const STATUS: Record<string, string> = { shortlisted: "Waiting for your decision", borrower_approved: "Approved", borrower_excluded: "Excluded", teaser_sent: "Approached", nda_signed: "Reviewing under NDA", declined: "Declined", dropped: "No longer on the deal" };

export default async function BorrowerLendersPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower") notFound();
  const canDecide = hasPermissionInActiveOrg(s.principal, "lender_list.approve");
  const canAnswer = hasPermissionInActiveOrg(s.principal, "question.answer");
  const canAccept = hasPermissionInActiveOrg(s.principal, "term_sheet.accept");
  if (!canDecide && !canAnswer) notFound();
  const r = await borrowerDealRoom(s.ctx);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Lenders</h1>
        <p className="text-sm text-slate-600">The arranger proposes lenders for your loan. No lender learns your company&apos;s name until you approve it and it signs a non-disclosure agreement. Every view of your documents in the deal room is recorded.</p>
        {r.deals.map((d) => {
          const lenders = r.lenders.filter((l) => l.dl.dealId === d.id);
          const qs = r.questions.filter((q) => q.dealId === d.id);
          const sheets = r.termSheets.filter((t) => t.dealId === d.id);
          if (!lenders.length && !qs.length && !sheets.length) return null;
          return (
            <Card key={d.id} title={`${d.code} · ${d.name}`}>
              {lenders.length > 0 && (
                <table>
                  <thead><tr><th>Lender</th><th>Status</th><th></th></tr></thead>
                  <tbody>
                    {lenders.map((l) => (
                      <tr key={l.dl.id}>
                        <td>{l.name}</td>
                        <td>{STATUS[l.dl.status] ?? l.dl.status}</td>
                        <td>
                          {canDecide && l.dl.status === "shortlisted" && (
                            <div className="flex flex-wrap gap-2">
                              <ActionForm action={decideAction} submit="Approve">
                                <input type="hidden" name="dealLenderId" value={l.dl.id} />
                                <input type="hidden" name="decision" value="approve" />
                              </ActionForm>
                              <ActionForm action={decideAction} submit="Exclude" submitClassName={btnSecondaryCls} className="flex gap-2">
                                <input type="hidden" name="dealLenderId" value={l.dl.id} />
                                <input type="hidden" name="decision" value="exclude" />
                                <input name="note" placeholder="Why (optional)" className={`${inputCls} w-40`} />
                              </ActionForm>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {qs.length > 0 && (
                <div className="mt-4 space-y-2">
                  <h3 className="font-semibold">Questions from lenders</h3>
                  {qs.map((q) => (
                    <div key={q.id} className="rounded border border-slate-200 p-2 text-sm">
                      <p>{q.question}</p>
                      {q.answer ? <p className="text-slate-600">Your answer: {q.answer} {q.status === "released" && <Badge tone="green">Shared with the lenders</Badge>}</p> : canAnswer && (
                        <ActionForm action={answerAction} submit="Send answer" className="mt-1 space-y-1">
                          <input type="hidden" name="questionId" value={q.id} />
                          <textarea name="answer" rows={2} required minLength={3} className={inputCls} aria-label="Your answer" />
                        </ActionForm>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {sheets.map((t) => (
                <div key={t.id} className="mt-4 rounded border border-slate-200 p-3 text-sm">
                  <h3 className="font-semibold">Term sheet, version {t.versionNo}</h3>
                  <pre className="mt-1 whitespace-pre-wrap text-xs">{t.body}</pre>
                  {r.kfs.filter((k) => k.termSheetId === t.id).map((k) => <KfsPanel key={k.id} kfs={k} canAck={canAccept && t.status === "issued"} />)}
                  {t.status === "accepted" ? <p className="mt-2">Accepted by {t.acceptedName} on {fmtDate(t.acceptedAt)}.</p> : canAccept && (
                    <ActionForm action={acceptAction} submit="Accept the term sheet" className="mt-2 space-y-2">
                      <input type="hidden" name="termSheetId" value={t.id} />
                      <Field label="Your full name"><input name="fullName" required minLength={3} className={inputCls} /></Field>
                      <label className="flex gap-2"><input type="checkbox" name="confirm" required />I accept this term sheet for my company (test signature)</label>
                    </ActionForm>
                  )}
                </div>
              ))}
            </Card>
          );
        })}
        {r.lenders.length === 0 && r.questions.length === 0 && <Card><p className="text-sm text-slate-600">No lenders proposed yet.</p></Card>}
        {r.views.length > 0 && (
          <Card title="Who opened your files">
            <p className="mb-2 text-sm text-slate-600">Every time a lender opens your deal room or downloads a file, it is recorded here.</p>
            <table data-testid="room-views">
              <thead><tr><th>When</th><th>Lender</th><th>What</th></tr></thead>
              <tbody>{r.views.map((v, i) => <tr key={i}><td>{fmtDate(v.at)}</td><td>{v.lender}</td><td>{v.action === "download" ? `Downloaded ${v.itemTitle ?? "a file"}` : "Opened the deal room"}</td></tr>)}</tbody>
            </table>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
