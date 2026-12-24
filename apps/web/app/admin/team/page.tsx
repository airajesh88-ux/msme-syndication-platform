import { hasPermissionInActiveOrg } from "@msme/authz";
import { workloadView } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, btnSecondaryCls, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { handOverAction, reassignTaskAction } from "./actions";

export default async function TeamPage() {
  const s = await requireSection("team");
  const { rows, staff, tasks: open } = await workloadView(s.ctx);
  const canReassign = hasPermissionInActiveOrg(s.principal, "task.reassign");
  const people = [...new Map(staff.map((p) => [p.id, p])).values()];
  return (
    <>
      <h1>Team workload</h1>
      <p className="text-sm text-slate-600">Open tasks for each person and for each role&apos;s shared queue, with how many are overdue and how old the oldest is.</p>
      <Card>
        <table className="w-full text-sm" data-testid="workload">
          <thead><tr className="text-left text-slate-500"><th>Person</th><th>Role</th><th>Open</th><th>Overdue</th><th>Oldest</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.user_id ?? "queue"}-${r.role}`} className="border-t border-slate-100">
                <td>{r.user_name ?? <span className="text-slate-500">Shared queue</span>}</td>
                <td>{r.roleName}</td>
                <td>{r.open}</td>
                <td>{r.overdue ? <Badge tone="red">{r.overdue}</Badge> : 0}</td>
                <td>{r.oldestDays} days</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="py-2 text-slate-500">No open tasks.</td></tr>}
          </tbody>
        </table>
      </Card>
      {canReassign && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card title="Hand over one person's tasks">
            <ActionForm action={handOverAction} submit="Hand over" submitClassName={btnSecondaryCls} confirm="Move every open task this person holds?">
              <Field label="From"><select name="fromUserId" className={inputCls} required>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="To" hint="Tasks for a role this person does not hold go back to that role's shared queue"><select name="toUserId" className={inputCls} required>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Reason"><input name="reason" className={inputCls} required minLength={5} placeholder="On leave until 6 January" /></Field>
            </ActionForm>
          </Card>
          <Card title="Give one task to a named person">
            <ActionForm action={reassignTaskAction} submit="Reassign" submitClassName={btnSecondaryCls}>
              <Field label="Task"><select name="taskId" className={inputCls} required>{open.map((t) => <option key={t.id} value={t.id}>{t.dealRef ? `${t.dealRef}: ` : ""}{t.title}</option>)}</select></Field>
              <Field label="To" hint="They must hold the task's role"><select name="toUserId" className={inputCls} required>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Reason"><input name="reason" className={inputCls} required minLength={5} /></Field>
            </ActionForm>
          </Card>
        </div>
      )}
    </>
  );
}
