import { hasPermissionInActiveOrg } from "@msme/authz";
import { systemHealth } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { retryJobAction, runJobAction } from "../actions";

export default async function HealthPage() {
  const s = await requireSection("health");
  const h = await systemHealth(s.ctx);
  const canRun = hasPermissionInActiveOrg(s.principal, "job.retry");
  return (
    <>
      <h1>System health</h1>
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Database">
          <p className="text-sm"><Badge tone="green">Connected</Badge> server time {h.database.now}</p>
        </Card>
        <Card title="Integrations">
          <ul className="text-sm">{h.integrations.map((i) => <li key={i.name}>{i.name}: {i.adapter} <Badge tone={i.status === "ok" ? "green" : "red"}>{i.status}</Badge></li>)}</ul>
        </Card>
      </div>
      <Card title="Jobs">
        <table>
          <thead><tr><th>Job</th><th>Last run</th><th>Result</th><th /></tr></thead>
          <tbody>
            {h.jobs.map((j) => (
              <tr key={j.name}>
                <td><code>{j.name}</code><div className="text-xs text-slate-500">{j.description}</div></td>
                <td>{fmtDate(j.last?.startedAt)}</td>
                <td>{j.last ? <Badge tone={j.last.status === "succeeded" ? "green" : j.last.status === "failed" ? "red" : "amber"}>{j.last.status}</Badge> : "—"}</td>
                <td>{canRun && <ActionForm action={runJobAction} submit="Run now" submitClassName={btnSecondaryCls}><input type="hidden" name="job" value={j.name} /></ActionForm>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title={`Failed runs (${h.failed.length})`}>
        <table className="text-xs">
          <thead><tr><th>Job</th><th>When</th><th>Error</th><th /></tr></thead>
          <tbody>{h.failed.map((r) => <tr key={r.id}><td>{r.job}</td><td>{fmtDate(r.startedAt)}</td><td>{r.error}</td><td>{canRun && <ActionForm action={retryJobAction} submit="Retry" submitClassName={btnSecondaryCls}><input type="hidden" name="runId" value={r.id} /></ActionForm>}</td></tr>)}</tbody>
        </table>
      </Card>
      <Card title={`Open exceptions (${h.openExceptions.length})`}>
        <table className="text-xs">
          <thead><tr><th>Code</th><th>Severity</th><th>Raised</th><th>Detail</th></tr></thead>
          <tbody>{h.openExceptions.map((e) => <tr key={e.id}><td><code>{e.code}</code></td><td><Badge tone={e.severity === "critical" ? "red" : "amber"}>{e.severity}</Badge></td><td>{fmtDate(e.raisedAt)}</td><td><pre className="max-w-md overflow-auto">{JSON.stringify(e.detail)}</pre></td></tr>)}</tbody>
        </table>
      </Card>
    </>
  );
}
