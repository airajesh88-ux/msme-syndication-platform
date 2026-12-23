import { hasPermissionInActiveOrg, ROLES, type RoleKey } from "@msme/authz";
import { listControls } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { controlTestAction } from "../controls-actions";

export default async function ControlsPage() {
  const s = await requireSection("controls");
  const rows = await listControls(s.ctx);
  const canTest = hasPermissionInActiveOrg(s.principal, "control.manage");
  return (
    <>
      <h1>Control register</h1>
      <p className="text-sm text-slate-600">Automated controls record a result each time their job runs. Manual controls are tested here; a failed test raises an exception for someone else to clear.</p>
      <Card>
        <table>
          <thead><tr><th>Control</th><th>Owner</th><th>How often</th><th>Last result</th>{canTest && <th>Record a test</th>}</tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.code}>
                <td>
                  <strong>{c.code}</strong> {c.name}
                  <div className="text-xs text-slate-500">{c.objective}</div>
                  <div className="text-xs text-slate-500">{c.kind}{c.linkedJob ? ` · job ${c.linkedJob}` : ""}{c.status === "planned" ? ` · arrives in ${c.milestone}` : ""}</div>
                  {c.runs.length > 0 && (
                    <details className="mt-1 text-xs"><summary className="cursor-pointer text-blue-700">Recent results</summary>
                      <ul className="mt-1 space-y-1">{c.runs.map(({ run, runBy }) => <li key={run.id}>{fmtDate(run.ranAt)} · {run.result} · {runBy ?? "system"}{run.notes ? ` · ${run.notes}` : ""}</li>)}</ul>
                    </details>
                  )}
                </td>
                <td className="text-xs">{ROLES[c.ownerRole as RoleKey]?.name ?? c.ownerRole}</td>
                <td className="text-xs">{c.frequency}</td>
                <td>{c.status === "planned" ? <Badge>planned</Badge> : !c.lastResult ? <Badge>not run yet</Badge> : c.lastResult === "pass" ? <Badge tone="green">pass</Badge> : <Badge tone="red">fail</Badge>}<div className="text-xs text-slate-500">{c.lastRunAt ? fmtDate(c.lastRunAt) : ""}</div></td>
                {canTest && (
                  <td>
                    {c.status === "active" && c.kind === "manual" ? (
                      <ActionForm action={controlTestAction} submit="Record" submitClassName={btnSecondaryCls} className="space-y-1">
                        <input type="hidden" name="controlCode" value={c.code} />
                        <select name="result" className={inputCls} aria-label="Result"><option value="pass">Pass</option><option value="fail">Fail</option></select>
                        <textarea name="notes" rows={2} required minLength={10} placeholder="What you tested and found" aria-label="What you tested and found" className={inputCls} />
                        <input name="evidenceRef" placeholder="Evidence reference (optional)" aria-label="Evidence reference" className={inputCls} />
                      </ActionForm>
                    ) : <span className="text-xs text-slate-500">{c.kind === "automated" ? "Runs by itself" : "Not live yet"}</span>}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
