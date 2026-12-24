import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DomainError, lenderClosing, lenderDealRoom } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { askAction, commitAction, disburseAction } from "../actions";

export default async function LenderRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender" || !hasPermissionInActiveOrg(s.principal, "deal_room.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const room = await lenderDealRoom(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && (e.code === "NO_ACCESS" || e.code === "NOT_FOUND")) return null;
    throw e;
  });
  if (!room) {
    return (
      <AppShell s={s}>
        <Alert tone="info">Your organisation has no current access to this deal room. Sign the NDA from Opportunities, or ask the arranger to renew access.</Alert>
      </AppShell>
    );
  }
  const canAct = hasPermissionInActiveOrg(s.principal, "commitment.make");
  const closing = await lenderClosing(s.ctx, id);
  const canConfirm = hasPermissionInActiveOrg(s.principal, "disbursement.confirm");
  const c = room.commitment;
  const hidden = <input type="hidden" name="dealId" value={id} />;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>{room.deal.code} · {room.deal.name}</h1>
        <p className="text-sm text-slate-600">Borrower: {room.borrower}. {fmtPaise(room.deal.amountPaise)} {room.deal.loanType.toLowerCase()}. Access until {fmtDate(room.grantExpiresAt)}. Your views and downloads are recorded.</p>
        <Card title="Documents">
          {room.items.length === 0 ? <p className="text-sm text-slate-600">Nothing shared yet.</p> : (
            <ul className="list-disc pl-5 text-sm">{room.items.map((i) => <li key={i.id}><a className="text-blue-700 underline" href={`/api/room/${i.id}`}>{i.title}</a>{i.kind === "information_memorandum" ? " (watermarked for you)" : ""}</li>)}</ul>
          )}
          <p className="mt-2 text-sm"><a className="text-blue-700 underline" href={`/api/room-pack/${room.deal.id}`}>Download the deal pack (JSON)</a> for your own systems: terms, key figures, your commitment, term sheets and released answers. Each download is recorded.</p>
        </Card>
        <Card title="Questions and answers">
          {room.questions.length === 0 ? <p className="text-sm text-slate-600">No questions yet.</p> : (
            <ul className="space-y-2 text-sm">{room.questions.map((q) => <li key={q.id} className="rounded border border-slate-200 p-2"><p>{q.question}</p><p className="text-slate-600">{q.status === "released" ? `Answer: ${q.answer}` : "Waiting for the answer."}</p></li>)}</ul>
          )}
          {canAct && (
            <ActionForm action={askAction} submit="Ask" className="mt-3 space-y-2">
              {hidden}
              <Field label="Ask a question" hint="The borrower answers; the answer is shared with every lender on the deal"><textarea name="question" rows={2} required minLength={5} className={inputCls} /></Field>
            </ActionForm>
          )}
        </Card>
        <Card title="Your commitment">
          {c && <p className="mb-2 text-sm">{c.status}: {fmtPaise(c.amountPaise)} at {c.rateBps / 100}% for {c.tenorMonths} months{c.allocatedPaise != null ? `; allocated ${fmtPaise(c.allocatedPaise)}` : ""}.</p>}
          {canAct && !(c?.allocatedPaise && c.allocatedPaise > 0n) && (
            <ActionForm action={commitAction} submit="Save commitment" className="grid gap-3 md:grid-cols-3">
              {hidden}
              <Field label="Amount (₹)"><input name="amountRupees" required defaultValue={c ? String(c.amountPaise / 100n) : ""} className={inputCls} /></Field>
              <Field label="Rate (% a year)"><input name="ratePct" required type="number" step="0.01" defaultValue={c ? c.rateBps / 100 : ""} className={inputCls} /></Field>
              <Field label="Tenor (months)"><input name="tenorMonths" required type="number" defaultValue={c?.tenorMonths ?? room.deal.tenorMonths ?? ""} className={inputCls} /></Field>
              <Field label="Status"><select name="status" defaultValue={c?.status ?? "indicative"} className={inputCls}><option value="indicative">Indicative</option><option value="firm">Firm</option><option value="withdrawn">Withdrawn</option></select></Field>
              <Field label="Conditions (optional)"><input name="conditions" defaultValue={c?.conditions ?? ""} className={inputCls} /></Field>
              {c?.status === "firm" && <Field label="Reason, if you withdraw" hint="Needed to withdraw a firm commitment; the borrower and the arranger are told"><input name="withdrawnReason" className={inputCls} /></Field>}
            </ActionForm>
          )}
        </Card>
        {(closing.conditions.length > 0 || closing.allocatedPaise) && (
          <Card title="Closing">
            {closing.conditions.length > 0 && <ul className="mb-2 list-disc pl-5 text-sm">{closing.conditions.map((c) => <li key={c.id}>{c.title}: {c.status}{c.dueOn ? `, due ${c.dueOn}` : ""}</li>)}</ul>}
            {closing.confirmed ? (
              <p className="text-sm">You confirmed disbursing {fmtPaise(closing.confirmed.amountPaise)} on {closing.confirmed.disbursedOn} (reference {closing.confirmed.reference}).</p>
            ) : closing.allocatedPaise && closing.state === "closing" && canConfirm ? (
              <ActionForm action={disburseAction} submit="Confirm disbursement" className="grid gap-3 md:grid-cols-3">
                {hidden}
                <Field label="Amount disbursed (₹)"><input name="amountRupees" required defaultValue={String(closing.allocatedPaise / 100n)} className={inputCls} /></Field>
                <Field label="Date"><input type="date" name="disbursedOn" required className={inputCls} /></Field>
                <Field label="Bank reference (UTR)"><input name="reference" required minLength={4} className={inputCls} /></Field>
              </ActionForm>
            ) : closing.allocatedPaise ? <p className="text-sm text-slate-600">Your allocation is {fmtPaise(closing.allocatedPaise)}. You confirm the disbursement here once the deal is at closing.</p> : null}
          </Card>
        )}
        {room.termSheets.map((t) => (
          <Card key={t.id} title={`Term sheet, version ${t.versionNo}`}>
            <pre className="whitespace-pre-wrap text-xs">{t.body}</pre>
            <p className="mt-2 text-sm">{t.status === "accepted" ? `Accepted by the borrower on ${fmtDate(t.acceptedAt)}.` : "Waiting for the borrower to accept."}</p>
          </Card>
        ))}
      </div>
    </AppShell>
  );
}
