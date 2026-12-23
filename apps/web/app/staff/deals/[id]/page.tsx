import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DomainError, getDeal, listDealMandates, STATE_LABELS, taskTargets, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, btnDangerCls, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { addTaskAction, sendMandateAction, transitionAction } from "../actions";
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
        </div>
        <Card>
          <dl className="grid gap-2 text-sm md:grid-cols-4">
            <div><dt className="text-slate-500">Borrower</dt><dd>{d.borrower}</dd></div>
            <div><dt className="text-slate-500">Amount</dt><dd>{fmtPaise(d.deal.amountPaise)} · {d.deal.loanType}</dd></div>
            <div><dt className="text-slate-500">Owner</dt><dd>{d.owner}</dd></div>
            <div><dt className="text-slate-500">In this stage since</dt><dd>{fmtDate(d.wf.stateEnteredAt)}</dd></div>
          </dl>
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
