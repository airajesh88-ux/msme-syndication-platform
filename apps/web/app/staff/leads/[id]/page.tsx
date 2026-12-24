import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { ACTIVITY_KINDS, DomainError, LOAN_TYPES, LOST_REASONS, getLead } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, btnDangerCls, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { activityAction, convertAction, qualifyAction, rejectLeadAction, takeLeadAction } from "../actions";
import { LEAD_STATUS, leadTone } from "../labels";

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "lead.manage")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await getLead(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const l = d.lead;
  const mine = l.ownerUserId === s.principal.userId;
  const open = l.status !== "converted" && l.status !== "rejected";
  const q = (l.qualification ?? null) as { answers?: Record<string, boolean>; failures?: string[]; note?: string | null } | null;
  const canConvert = hasPermissionInActiveOrg(s.principal, "deal.create");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link className="text-blue-700 underline" href="/staff/leads">All leads</Link></p>
        <div className="flex flex-wrap items-center gap-3">
          <h1>{l.code} · {l.companyName}</h1>
          <Badge tone={leadTone(l.status)}>{LEAD_STATUS[l.status] ?? l.status}</Badge>
        </div>
        {d.deal && <Alert tone="success">Converted to deal <Link className="underline" href={`/staff/deals/${d.deal.id}`}>{d.deal.code}</Link>.</Alert>}
        {l.status === "rejected" && <Alert tone="warn">Closed: {l.rejectedReason}</Alert>}
        <Card>
          <dl className="grid gap-2 text-sm md:grid-cols-4">
            <div><dt className="text-slate-500">Contact</dt><dd>{l.contactName}{l.contactEmail && <div className="text-xs">{l.contactEmail}</div>}{d.phone && <div className="text-xs">{d.phone}</div>}</dd></div>
            <div><dt className="text-slate-500">Business</dt><dd>{l.sector} · {l.turnoverBand}{l.city && <div className="text-xs">{l.city}</div>}</dd></div>
            <div><dt className="text-slate-500">Needs</dt><dd>{fmtPaise(l.requestedAmountPaise)}{l.purpose && <div className="text-xs">{l.purpose}</div>}</dd></div>
            <div><dt className="text-slate-500">Source and owner</dt><dd>{l.source === "partner" ? `Partner ${d.partnerCode} (${d.partnerName})` : "Direct"}<div className="text-xs">{d.ownerName ? `Owner: ${d.ownerName}` : "No owner yet"}</div></dd></div>
          </dl>
          {open && !l.ownerUserId && (
            <div className="mt-3"><ActionForm action={takeLeadAction} submit="Take this lead"><input type="hidden" name="leadId" value={l.id} /></ActionForm></div>
          )}
          {open && l.ownerUserId && !mine && <p className="mt-3 text-sm text-slate-600">Only the owner can work this lead.</p>}
        </Card>

        <Card title="Qualification checklist (credit policy)">
          <p className="mb-2 text-xs text-slate-500">Amount must be {fmtPaise(d.checklist.min_amount_paise)} to {fmtPaise(d.checklist.max_amount_paise)}, in an eligible manufacturing sector, with every required answer Yes.</p>
          {q?.failures && q.failures.length > 0 && <Alert tone="warn">Not yet met: {q.failures.join("; ")}</Alert>}
          {mine && open ? (
            <ActionForm action={qualifyAction} submit="Check against policy" submitClassName={btnSecondaryCls}>
              <input type="hidden" name="leadId" value={l.id} />
              <table>
                <tbody>
                  {d.checklist.items.map((item) => (
                    <tr key={item.key}>
                      <td className="text-sm">{item.question}{!item.required && <span className="text-xs text-slate-500"> (optional)</span>}</td>
                      <td className="whitespace-nowrap text-sm">
                        <label className="mr-3"><input type="radio" name={`q_${item.key}`} value="yes" defaultChecked={q?.answers?.[item.key] === true} /> Yes</label>
                        <label><input type="radio" name={`q_${item.key}`} value="no" defaultChecked={q?.answers?.[item.key] === false} /> No</label>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Field label="Note (optional)"><input name="note" defaultValue={q?.note ?? ""} className={inputCls} /></Field>
            </ActionForm>
          ) : (
            <ul className="text-sm">{d.checklist.items.map((item) => <li key={item.key}>{q?.answers?.[item.key] === true ? "✓" : q?.answers?.[item.key] === false ? "✗" : "·"} {item.question}</li>)}</ul>
          )}
        </Card>

        {mine && l.status === "qualified" && canConvert && (
          <Card title="Convert to a deal">
            <ActionForm action={convertAction} submit="Create the deal" className="grid gap-3 md:grid-cols-2">
              <input type="hidden" name="leadId" value={l.id} />
              <Field label="Deal name"><input name="dealName" required minLength={3} defaultValue={l.purpose ?? ""} className={inputCls} /></Field>
              <Field label="Loan type"><select name="loanType" className={inputCls}>{LOAN_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
              <Field label="Borrower" hint="Pick an existing borrower, or add this company as a new one">
                <select name="borrowerOrgId" className={inputCls} defaultValue="new">
                  <option value="new">New borrower: {l.companyName}</option>
                  {d.borrowers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
              <Field label="New borrower's name"><input name="newBorrowerName" defaultValue={l.companyName} className={inputCls} /></Field>
            </ActionForm>
          </Card>
        )}

        <Card title="Activity">
          {mine && open && (
            <ActionForm action={activityAction} submit="Log it" submitClassName={btnSecondaryCls} className="mb-3 grid gap-2 md:grid-cols-[8rem_1fr_auto_auto_auto]">
              <input type="hidden" name="leadId" value={l.id} />
              <select name="kind" className={inputCls} aria-label="Kind">{ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
              <input name="summary" required minLength={3} placeholder="What happened" aria-label="What happened" className={inputCls} />
              <label className="flex items-center gap-1 text-xs">Follow up on <input type="date" name="nextActionOn" aria-label="Follow-up date" className={`${inputCls} w-36`} /></label>
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="isPrivate" /> Private note</label>
            </ActionForm>
          )}
          {d.activities.length === 0 ? <p className="text-sm text-slate-600">Nothing logged yet.</p> : (
            <ul className="space-y-2 text-sm">
              {d.activities.map(({ a, author }) => (
                <li key={a.id}><span className="text-slate-500">{fmtDate(a.occurredAt)} · {a.kind} · {author}</span>{a.isPrivate && <> <Badge>private</Badge></>}<div>{a.summary}</div></li>
              ))}
            </ul>
          )}
        </Card>

        {mine && open && (
          <Card title="Close this lead">
            <ActionForm action={rejectLeadAction} submit="Close lead" submitClassName={btnDangerCls} className="flex flex-wrap items-start gap-2" confirm="Close this lead?">
              <input type="hidden" name="leadId" value={l.id} />
              <select name="category" className={`${inputCls} w-64`} aria-label="Why it was lost">{Object.entries(LOST_REASONS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>
              <input name="reason" required minLength={5} placeholder="Reason" aria-label="Reason" className={`${inputCls} w-96`} />
            </ActionForm>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
