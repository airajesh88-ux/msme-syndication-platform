import { hasPermissionInActiveOrg } from "@msme/authz";
import { securityOverview } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { addAllowlistAction, removeAllowlistAction, revokeSessionAction } from "../actions";

export default async function SecurityAdmin() {
  const s = await requireSection("security");
  const o = await securityOverview(s.ctx);
  const canAllowlist = hasPermissionInActiveOrg(s.principal, "security.ip_allowlist.change");
  const canRevoke = hasPermissionInActiveOrg(s.principal, "user.force_signout");
  return (
    <>
      <h1>Security</h1>
      {o.alerts.length > 0 && (
        <Card title="Security alerts (sent to risk and compliance)">
          <ul className="space-y-1 text-sm">{o.alerts.map((a) => <li key={a.seq}><Badge tone="red">{a.action.replace("security.alert.", "")}</Badge> {fmtDate(a.occurredAt)} · user {a.entityId?.slice(0, 13)}</li>)}</ul>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Locked accounts">
          {o.locked.length === 0 ? <p className="text-sm text-slate-600">None.</p> : <ul className="text-sm">{o.locked.map((u) => <li key={u.id}>{u.email} until {fmtDate(u.lockedUntil)}</li>)}</ul>}
        </Card>
        <Card title="Admin IP allowlist">
          <p className="mb-2 text-xs text-slate-600">Enforced when the <code>admin.ip_allowlist</code> flag is on. Empty list means no restriction.</p>
          <ul className="mb-3 space-y-1 text-sm">
            {o.allowlist.map((a) => (
              <li key={a.id} className="flex items-center gap-2"><code>{a.cidr}</code> {a.note}
                {hasPermissionInActiveOrg(s.principal, "security.ip_allowlist.change") ? (
                  <ActionForm action={removeAllowlistAction} submit="Remove" submitClassName="text-xs text-red-700 underline" className="inline"><input type="hidden" name="id" value={a.id} /></ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
          {canAllowlist && (
            <ActionForm action={addAllowlistAction} submit="Add range" submitClassName={btnSecondaryCls} className="flex flex-wrap gap-2">
              <input name="cidr" placeholder="203.0.113.0/24" required className={inputCls} />
              <input name="note" placeholder="Office network" required className={inputCls} />
            </ActionForm>
          )}
        </Card>
      </div>
      <Card title="Failed sign-ins and step-up failures">
        <table className="text-xs">
          <thead><tr><th>When</th><th>Event</th><th>User</th><th>IP</th></tr></thead>
          <tbody>{o.failed.map((f) => <tr key={f.seq}><td>{fmtDate(f.occurredAt)}</td><td><code>{f.action}</code></td><td>{f.entityId?.slice(0, 13) ?? "unknown email"}</td><td>{f.ip ?? "—"}</td></tr>)}</tbody>
        </table>
      </Card>
      <Card title={`Active sessions (${o.sessions.length})`}>
        <table className="text-xs">
          <thead><tr><th>User</th><th>Started</th><th>Last active</th><th>Second factor</th><th>IP</th><th /></tr></thead>
          <tbody>
            {o.sessions.map((x) => (
              <tr key={x.id}>
                <td>{x.email}</td><td>{fmtDate(x.createdAt)}</td><td>{fmtDate(x.updatedAt)}</td><td>{x.mfaVerifiedAt ? fmtDate(x.mfaVerifiedAt) : <Badge tone="amber">not checked</Badge>}</td><td>{x.ip ?? "—"}</td>
                <td>{canRevoke && x.id !== s.sessionId && <ActionForm action={revokeSessionAction} submit="Revoke" submitClassName="text-xs text-red-700 underline"><input type="hidden" name="id" value={x.id} /></ActionForm>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Break-glass use">
        {o.breakGlass.length === 0 ? <p className="text-sm text-slate-600">No emergency access recorded.</p> : (
          <ul className="text-sm">{o.breakGlass.map((b) => <li key={b.id}>{fmtDate(b.startedAt)}: {b.reason}</li>)}</ul>
        )}
        <p className="mt-2 text-xs text-slate-500">The break-glass account is created outside the console (see docs/runbooks/break-glass.md); every use alerts risk and compliance.</p>
      </Card>
    </>
  );
}
