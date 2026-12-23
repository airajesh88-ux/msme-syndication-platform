import { hasPermissionInActiveOrg } from "@msme/authz";
import { diffConfig, listConfig } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { configAction } from "../actions";

export default async function ConfigPage() {
  const s = await requireSection("config");
  const items = await listConfig(s.ctx);
  const canChange = hasPermissionInActiveOrg(s.principal, "config.change");
  return (
    <>
      <h1>Configuration centre</h1>
      <p className="text-sm text-slate-600">Every change is a new version with an effective date, proposed by a maker and applied only after a checker approves it.</p>
      {items.map((i) => (
        <Card key={i.key} title={i.description} actions={<Badge>{i.category}</Badge>}>
          <p className="text-xs text-slate-500"><code>{i.key}</code> · effective now: version {i.effective?.version ?? "—"}</p>
          <pre className="mt-2 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(i.effective?.value, null, 2)}</pre>
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-slate-700">Versions ({i.versions.length})</summary>
            <table className="mt-2">
              <thead><tr><th>Version</th><th>Status</th><th>Effective from</th><th>Changes from previous</th></tr></thead>
              <tbody>
                {i.versions.map((v, idx) => {
                  const prev = i.versions[idx + 1];
                  const d = prev ? diffConfig(prev.value, v.value) : [];
                  return (
                    <tr key={v.id}>
                      <td>{v.version}</td>
                      <td><Badge tone={v.status === "approved" ? "green" : v.status === "pending" ? "amber" : "red"}>{v.status}</Badge></td>
                      <td>{fmtDate(v.effectiveFrom)}</td>
                      <td className="text-xs">{d.map((x) => <div key={x.path}><code>{x.path}</code>: {JSON.stringify(x.from)} → {JSON.stringify(x.to)}</div>)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
          {canChange && (
            <details className="mt-2">
              <summary className="cursor-pointer text-sm text-blue-700">Propose a new version</summary>
              <ActionForm action={configAction} submit="Propose version" className="mt-2 space-y-2">
                <input type="hidden" name="key" value={i.key} />
                <Field label="Value (JSON)"><textarea name="value" rows={6} defaultValue={JSON.stringify(i.effective?.value, null, 2)} className={`${inputCls} font-mono`} /></Field>
                <Field label="Effective from (India time)" hint="Leave empty to apply as soon as it is approved."><input name="effectiveFrom" type="datetime-local" className={inputCls} /></Field>
                <Field label="Reason"><input name="reason" required minLength={5} className={inputCls} /></Field>
              </ActionForm>
            </details>
          )}
        </Card>
      ))}
    </>
  );
}
