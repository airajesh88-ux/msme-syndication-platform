import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { ACTION_COMPLETED_TASKS, runIfStale, STATE_LABELS, taskInbox, type DealState } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { claimAction, completeAction, releaseAction } from "./actions";

type Row = Awaited<ReturnType<typeof taskInbox>>["mine"][number];

function TaskRow({ r, me, canWork }: { r: Row; me: string; canWork: boolean }) {
  const { task, timer } = r;
  const overdue = task.dueAt < new Date() || (timer?.breachCount ?? 0) > 0;
  const mine = task.assigneeUserId === me;
  return (
    <li className="rounded border border-slate-200 p-3" data-testid="task">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-sm">{task.title}</strong>
        {task.dealRef && <Badge>{task.dealRef}</Badge>}
        {task.workflowState && <span className="text-xs text-slate-500">{STATE_LABELS[task.workflowState as DealState]}</span>}
        {overdue ? <Badge tone="red">overdue</Badge> : null}
        {timer?.escalatedToRole && <Badge tone="amber">escalated</Badge>}
      </div>
      <p className="mt-1 text-xs text-slate-600">
        Due {fmtDate(timer?.dueAt ?? task.dueAt)} · {mine ? "assigned to you" : r.assigneeName ? `with ${r.assigneeName}` : `for any ${task.assigneeRole.replace(/_/g, " ")}`}
      </p>
      {task.description && <p className="mt-1 text-sm text-slate-700">{task.description}</p>}
      {task.href && task.href.startsWith("/") && <p className="mt-1 text-sm"><Link className="text-blue-700 underline" href={task.href}>Open it here</Link></p>}
      {canWork && (
        <div className="mt-2 flex flex-wrap items-start gap-3">
          {!(task.templateKey && ACTION_COMPLETED_TASKS.includes(task.templateKey)) && (
            <ActionForm action={completeAction} submit="Mark done" className="flex flex-wrap items-start gap-2">
              <input type="hidden" name="taskId" value={task.id} />
              <input name="note" required minLength={3} placeholder="What was done" aria-label="What was done" className={`${inputCls} w-72`} />
            </ActionForm>
          )}
          {!task.assigneeUserId && (
            <ActionForm action={claimAction} submit="Take it" submitClassName={btnSecondaryCls}><input type="hidden" name="taskId" value={task.id} /></ActionForm>
          )}
          {mine && (
            <ActionForm action={releaseAction} submit="Hand back" submitClassName={btnSecondaryCls}><input type="hidden" name="taskId" value={task.id} /></ActionForm>
          )}
        </div>
      )}
    </li>
  );
}

export default async function TasksPage() {
  const s = await requireSession();
  if (!hasPermissionInActiveOrg(s.principal, "task.view")) notFound();
  await runIfStale("workflow.sla_check", 15);
  const inbox = await taskInbox(s.ctx);
  const canWork = !s.principal.viewAsReadOnly;
  const me = s.principal.userId;
  const overdue = inbox.mine.filter((r) => r.task.dueAt < new Date());
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Tasks</h1>
        <p className="text-sm text-slate-600">
          {inbox.mine.length === 0 ? "Nothing waiting for you." : `${inbox.mine.length} open${overdue.length ? `, ${overdue.length} overdue` : ""}.`} A missed deadline goes to a manager, and a second miss becomes a control exception.
        </p>
        {inbox.escalated.length > 0 && (
          <Card title="Escalated to you">
            <ul className="space-y-2">{inbox.escalated.map((r) => <TaskRow key={r.task.id} r={r} me={me} canWork={canWork} />)}</ul>
          </Card>
        )}
        <Card title="Your tasks and your role's tasks">
          {inbox.mine.length === 0 ? <p className="text-sm text-slate-600">No open tasks.</p> : <ul className="space-y-2">{inbox.mine.map((r) => <TaskRow key={r.task.id} r={r} me={me} canWork={canWork} />)}</ul>}
        </Card>
        {inbox.done.length > 0 && (
          <Card title="Recently done by you">
            <ul className="space-y-1 text-sm">{inbox.done.map((r) => <li key={r.task.id}>{r.task.title} {r.task.dealRef && <Badge>{r.task.dealRef}</Badge>} <span className="text-xs text-slate-500">{fmtDate(r.task.completedAt)}</span></li>)}</ul>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
