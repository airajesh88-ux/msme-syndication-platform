import Link from "next/link";
import { hasPermissionInActiveOrg, ROLES, type RoleKey } from "@msme/authz";
import { listExceptions } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { clearExceptionAction, takeExceptionAction } from "../controls-actions";

const sevTone = { critical: "red", high: "red", medium: "amber", low: "slate" } as const;

export default async function ExceptionsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const s = await requireSection("exceptions");
  const { status } = await searchParams;
  const view = status === "cleared" || status === "all" ? status : "open";
  const { list, ageing } = await listExceptions(s.ctx, { status: view });
  const canClear = hasPermissionInActiveOrg(s.principal, "exception.clear");
  const canTake = canClear || hasPermissionInActiveOrg(s.principal, "control.manage");
  return (
    <>
      <h1>Exceptions</h1>
      <p className="text-sm text-slate-600">Raised by failed checks: missed deadlines, failed control tests, red risk indicators and audit chain breaks. Overdue exceptions escalate daily. Whoever caused an exception cannot clear it.</p>
      <div className="grid gap-3 md:grid-cols-4">
        {ageing.map((a) => (
          <Card key={a.bucket}><div className="text-xs text-slate-500">Open, {a.bucket}</div><div className="text-2xl font-semibold">{a.count}</div></Card>
        ))}
      </div>
      <p className="text-sm">
        {(["open", "cleared", "all"] as const).map((v) => <Link key={v} href={`/admin/exceptions?status=${v}`} className={`mr-3 ${v === view ? "font-semibold" : "text-blue-700 underline"}`}>{v === "open" ? "Open" : v === "cleared" ? "Cleared" : "All"}</Link>)}
      </p>
      <Card>
        {list.length === 0 ? <p className="text-sm text-slate-600">No exceptions here.</p> : (
          <table>
            <thead><tr><th>Exception</th><th>Raised</th><th>Owner</th><th>Status</th>{(canClear || canTake) && view !== "cleared" && <th>Action</th>}</tr></thead>
            <tbody>
              {list.map(({ e, assigneeName, clearedByName, bucket, overdue }) => (
                <tr key={e.id}>
                  <td>
                    <Badge tone={sevTone[e.severity as keyof typeof sevTone] ?? "slate"}>{e.severity}</Badge> {e.title ?? e.code}
                    <div className="text-xs text-slate-500">{e.code}{e.controlCode ? ` · control ${e.controlCode}` : ""}{e.escalationLevel > 0 ? ` · escalated ${e.escalationLevel}×` : ""}</div>
                    {e.clearNote && <div className="text-xs text-slate-600">Cleared by {clearedByName}: {e.clearNote}</div>}
                  </td>
                  <td className="text-xs">{fmtDate(e.raisedAt)}<div>{bucket}</div></td>
                  <td className="text-xs">{ROLES[(e.ownerRole ?? "risk_compliance") as RoleKey]?.name}{assigneeName && <div>with {assigneeName}</div>}</td>
                  <td>{e.status === "open" ? (overdue ? <Badge tone="red">overdue</Badge> : <Badge tone="amber">open</Badge>) : <Badge tone="green">cleared</Badge>}<div className="text-xs text-slate-500">{e.status === "open" && e.dueAt ? `due ${fmtDate(e.dueAt)}` : ""}</div></td>
                  {(canClear || canTake) && view !== "cleared" && (
                    <td>
                      {e.status === "open" && (
                        <div className="space-y-2">
                          {canTake && e.assignedTo !== s.principal.userId && (
                            <ActionForm action={takeExceptionAction} submit="Take it" submitClassName={btnSecondaryCls}><input type="hidden" name="id" value={e.id} /></ActionForm>
                          )}
                          {canClear && (
                            <ActionForm action={clearExceptionAction} submit="Clear" submitClassName={btnSecondaryCls} className="space-y-1">
                              <input type="hidden" name="id" value={e.id} />
                              <textarea name="note" rows={2} required minLength={10} placeholder="How it was resolved" aria-label="How it was resolved" className={inputCls} />
                            </ActionForm>
                          )}
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
