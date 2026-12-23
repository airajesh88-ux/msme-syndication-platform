import { CHECKER_PERMISSION, hasPermissionInActiveOrg } from "@msme/authz";
import { listChangeRequests } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { approveAction, cancelAction, rejectAction } from "../actions";

const tone = { pending: "amber", approved: "green", rejected: "red", cancelled: "slate", failed: "red" } as const;

export default async function ApprovalsPage() {
  const s = await requireSection("approvals");
  const rows = await listChangeRequests(s.ctx);
  const pending = rows.filter((r) => r.status === "pending");
  const decided = rows.filter((r) => r.status !== "pending");
  return (
    <>
      <h1>Approvals (maker and checker)</h1>
      <p className="text-sm text-slate-600">A change applies only when someone other than its maker, holding the checker permission, approves it. Approving needs a fresh second-factor check.</p>
      <Card title={`Waiting (${pending.length})`}>
        {pending.length === 0 && <p className="text-sm text-slate-600">Nothing waiting.</p>}
        <div className="space-y-4">
          {pending.map((r) => (
            <div key={r.id} className="rounded border border-slate-200 p-3" data-testid="change-request">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="amber">{r.type}</Badge>
                <strong className="text-sm">{r.summary}</strong>
                <span className="text-xs text-slate-500">proposed {fmtDate(r.createdAt)}</span>
              </div>
              <p className="mt-1 text-sm">Reason: {r.makerReason}</p>
              <details className="mt-1 text-xs"><summary className="cursor-pointer text-slate-600">Details</summary><pre className="overflow-auto">{JSON.stringify(r.payload, null, 2)}</pre></details>
              {r.makerId === s.user.id ? (
                <ActionForm action={cancelAction} submit="Cancel my request" submitClassName={`${btnSecondaryCls} mt-2`}>
                  <input type="hidden" name="id" value={r.id} />
                </ActionForm>
              ) : !CHECKER_PERMISSION[r.type] || !hasPermissionInActiveOrg(s.principal, CHECKER_PERMISSION[r.type]!) ? (
                <p className="mt-2 text-sm text-slate-600">Waiting for someone who can approve this kind of change.</p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  <ActionForm action={approveAction} submit="Approve" className="flex gap-2">
                    <input type="hidden" name="id" value={r.id} />
                    <input name="comment" placeholder="Checker comment" className={inputCls} />
                  </ActionForm>
                  <ActionForm action={rejectAction} submit="Reject" submitClassName={btnSecondaryCls} className="flex gap-2">
                    <input type="hidden" name="id" value={r.id} />
                    <input name="comment" required minLength={5} placeholder="Why rejected" className={inputCls} />
                  </ActionForm>
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>
      <Card title="Decided">
        <table>
          <thead><tr><th>Change</th><th>Status</th><th>Decided</th><th>Comment</th></tr></thead>
          <tbody>
            {decided.map((r) => (
              <tr key={r.id}><td>{r.summary}<div className="text-xs text-slate-500">{r.type}</div></td><td><Badge tone={tone[r.status]}>{r.status}</Badge></td><td>{fmtDate(r.decidedAt)}</td><td>{r.checkerComment}</td></tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
