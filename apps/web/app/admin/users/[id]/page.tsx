import { ROLES, hasPermissionInActiveOrg } from "@msme/authz";
import { getUserDetail, listOrgs, orgPeople } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnDangerCls, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { assignRoleAction, forceSignOutAction, managerAction, resetMfaAction, revokeRoleAction, userStatusAction } from "../../actions";

export default async function UserDetail({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSection("users");
  const { id } = await params;
  const [{ user, memberships, sessions }, orgs] = await Promise.all([getUserDetail(s.ctx, id), listOrgs(s.ctx)]);
  const self = user.id === s.user.id;
  const may = (perm: Parameters<typeof hasPermissionInActiveOrg>[1]) => !self && hasPermissionInActiveOrg(s.principal, perm);
  const anyControl = may("user.force_signout") || may("user.deactivate") || may("user.mfa.reset");
  const activeOrgs = [...new Map(memberships.filter((m) => m.status === "active").map((m) => [m.orgId, m])).values()];
  const people = may("user.role.assign") ? await Promise.all(activeOrgs.map(async (m) => ({ orgId: m.orgId, orgName: m.orgName, managerUserId: m.managerUserId, people: (await orgPeople(s.ctx, m.orgId)).filter((p) => p.id !== user.id) }))) : [];
  return (
    <>
      <h1>{user.name}</h1>
      <p className="text-sm text-slate-600">{user.email} · created {fmtDate(user.createdAt)} · {user.status === "active" ? <Badge tone="green">Active</Badge> : <Badge tone="red">Deactivated</Badge>} {user.twoFactorEnabled && <Badge tone="green">Authenticator app</Badge>}</p>
      {self && <p className="text-sm text-amber-800">You cannot change your own roles, status or second factor.</p>}
      {people.length > 0 && (
        <Card title="Manager">
          <p className="mb-2 text-sm text-slate-600">When this person misses a task deadline, their named manager is told as well as the escalation role.</p>
          {people.map((o) => (
            <ActionForm key={o.orgId} action={managerAction} submit="Save manager" submitClassName={btnSecondaryCls} className="mb-2 flex flex-wrap items-end gap-2">
              <input type="hidden" name="userId" value={user.id} />
              <input type="hidden" name="orgId" value={o.orgId} />
              <Field label={`Manager in ${o.orgName}`}><select name="managerUserId" defaultValue={o.managerUserId ?? ""} className={inputCls}><option value="">No named manager</option>{o.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}</select></Field>
            </ActionForm>
          ))}
        </Card>
      )}
      <Card title="Roles">
        <table>
          <thead><tr><th>Role</th><th>Organisation</th><th>Approval limit</th><th>Status</th><th>Since</th><th /></tr></thead>
          <tbody>
            {memberships.map((m) => (
              <tr key={m.id}>
                <td>{ROLES[m.roleKey as keyof typeof ROLES]?.name ?? m.roleKey}</td>
                <td>{m.orgName}</td>
                <td>{fmtPaise(m.limit)}</td>
                <td>{m.status === "active" ? <Badge tone="green">Active</Badge> : <Badge>Removed</Badge>}</td>
                <td>{fmtDate(m.createdAt)}</td>
                <td>
                  {m.status === "active" && may("user.role.assign") && (
                    <ActionForm action={revokeRoleAction} submit="Remove" submitClassName={btnSecondaryCls} className="flex gap-2">
                      <input type="hidden" name="membershipId" value={m.id} />
                      <input type="hidden" name="userId" value={user.id} />
                      <input name="reason" required minLength={5} placeholder="Reason" className={inputCls} />
                    </ActionForm>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {(may("user.role.assign") || anyControl) && (
        <div className="grid gap-4 md:grid-cols-2">
          {may("user.role.assign") && <Card title="Assign a role">
            <ActionForm action={assignRoleAction} submit="Assign role">
              <input type="hidden" name="userId" value={user.id} />
              <Field label="Organisation">
                <select name="orgId" className={inputCls} defaultValue={memberships.find((m) => m.status === "active")?.orgId}>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
              </Field>
              <Field label="Role" hint="Privileged roles need a second person to approve.">
                <select name="roleKey" className={inputCls}>
                  {Object.entries(ROLES).filter(([k]) => k !== "super_admin").map(([k, r]) => <option key={k} value={k}>{r.name} ({r.orgType}){r.privileged ? " · privileged" : ""}</option>)}
                </select>
              </Field>
              <Field label="Credit approval limit in rupees (credit roles only)"><input name="limitRupees" type="number" min="0" className={inputCls} /></Field>
              <Field label="Reason"><input name="reason" required minLength={5} className={inputCls} /></Field>
            </ActionForm>
          </Card>}
          {anyControl && <Card title="Account controls">
            <div className="space-y-4">
              {may("user.force_signout") && <ActionForm action={forceSignOutAction} submit="Sign out of every session" submitClassName={btnSecondaryCls}>
                <input type="hidden" name="userId" value={user.id} />
              </ActionForm>}
              {may("user.deactivate") && <ActionForm action={userStatusAction} submit={user.status === "active" ? "Deactivate user" : "Reactivate user"} submitClassName={user.status === "active" ? btnDangerCls : btnSecondaryCls}>
                <input type="hidden" name="userId" value={user.id} />
                <input type="hidden" name="status" value={user.status === "active" ? "deactivated" : "active"} />
                <Field label="Reason"><input name="reason" required minLength={5} className={inputCls} /></Field>
              </ActionForm>}
              {may("user.mfa.reset") && <ActionForm action={resetMfaAction} submit="Reset second factor" submitClassName={btnDangerCls} confirm="Reset this user's second factor? They will have to enrol again.">
                <input type="hidden" name="userId" value={user.id} />
                <Field label="How you confirmed their identity" hint="For example: video call with photo ID matched to HR records."><input name="identityCheck" required minLength={10} className={inputCls} /></Field>
              </ActionForm>}
            </div>
          </Card>}
        </div>
      )}
      <Card title="Active sessions">
        <table>
          <thead><tr><th>Started</th><th>Last active</th><th>Second factor checked</th><th>IP</th></tr></thead>
          <tbody>
            {sessions.map((x) => <tr key={x.id}><td>{fmtDate(x.createdAt)}</td><td>{fmtDate(x.updatedAt)}</td><td>{fmtDate(x.mfaVerifiedAt)}</td><td>{x.ip ?? "—"}</td></tr>)}
          </tbody>
        </table>
      </Card>
    </>
  );
}
