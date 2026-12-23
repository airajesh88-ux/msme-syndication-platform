import { hasPermissionInActiveOrg } from "@msme/authz";
import { getRoleMatrix } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Card, Field, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { roleMatrixAction } from "../actions";

export default async function RolesPage() {
  const s = await requireSection("roles");
  const m = await getRoleMatrix(s.ctx);
  const grants = new Set(m.grants);
  const roles = [...m.roles].sort((a, b) => a.orgType.localeCompare(b.orgType));
  return (
    <>
      <h1>Roles and permission matrix</h1>
      <Card>
        <div className="overflow-auto">
          <table className="text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 bg-white">Permission</th>
                {roles.map((r) => <th key={r.key} className="whitespace-nowrap [writing-mode:vertical-rl]">{r.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {m.permissions.map((p) => (
                <tr key={p.key}>
                  <td className="sticky left-0 whitespace-nowrap bg-white" title={p.description}><code>{p.key}</code>{p.stepUp && " ★"}</td>
                  {roles.map((r) => <td key={r.key} className="text-center">{grants.has(`${r.key}:${p.key}`) ? "●" : ""}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-slate-500">★ needs a fresh second-factor check. Segregation-of-duties rules apply on top of this matrix.</p>
      </Card>
      {hasPermissionInActiveOrg(s.principal, "role.matrix.change") && (
        <Card title="Propose a change">
          <ActionForm action={roleMatrixAction} submit="Propose change" className="grid gap-3 md:grid-cols-2">
            <Field label="Role">
              <select name="roleKey" className={inputCls}>{roles.filter((r) => r.key !== "super_admin").map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</select>
            </Field>
            <Field label="Reason"><input name="reason" required minLength={5} className={inputCls} /></Field>
            <Field label="Add permissions (hold Ctrl to choose several)">
              <select name="add" multiple size={8} className={inputCls}>{m.permissions.map((p) => <option key={p.key}>{p.key}</option>)}</select>
            </Field>
            <Field label="Remove permissions">
              <select name="remove" multiple size={8} className={inputCls}>{m.permissions.map((p) => <option key={p.key}>{p.key}</option>)}</select>
            </Field>
          </ActionForm>
        </Card>
      )}
    </>
  );
}
