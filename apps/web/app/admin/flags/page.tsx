import { hasPermissionInActiveOrg } from "@msme/authz";
import { listFlags, listOrgs } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { flagAction } from "../actions";

export default async function FlagsPage() {
  const s = await requireSection("flags");
  const [flags, orgs] = await Promise.all([listFlags(s.ctx), listOrgs(s.ctx)]);
  const env = process.env.APP_ENV ?? "local";
  const canChange = hasPermissionInActiveOrg(s.principal, "feature_flag.change");
  return (
    <>
      <h1>Feature flags</h1>
      <p className="text-sm text-slate-600">Environment: <code>{env}</code>. An organisation's setting overrides the environment setting. Every change is logged.</p>
      <Card>
        <table>
          <thead><tr><th>Flag</th><th>Current settings</th>{canChange && <th>Change</th>}</tr></thead>
          <tbody>
            {flags.map((f) => (
              <tr key={f.key}>
                <td><code>{f.key}</code><div className="text-xs text-slate-500">{f.description}</div></td>
                <td className="text-xs">
                  {f.rows.length === 0 && <span className="text-slate-500">Default</span>}
                  {f.rows.map((r) => <div key={r.id}>{r.environment} · {r.orgId ? orgs.find((o) => o.id === r.orgId)?.name : "all organisations"}: {r.enabled ? <Badge tone="green">on</Badge> : <Badge>off</Badge>}</div>)}
                </td>
                {canChange && <td>
                  <ActionForm action={flagAction} submit="Save" submitClassName={btnSecondaryCls} className="flex flex-wrap gap-2">
                    <input type="hidden" name="key" value={f.key} />
                    <select name="orgId" className={inputCls}><option value="">All organisations</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
                    <select name="enabled" className={inputCls}><option value="true">On</option><option value="false">Off</option></select>
                  </ActionForm>
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
