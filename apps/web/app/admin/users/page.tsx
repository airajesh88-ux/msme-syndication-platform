import Link from "next/link";
import { ROLES, can } from "@msme/authz";
import { listOrgs, listUsers } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { inviteAction } from "../actions";

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const s = await requireSection("users");
  const { q } = await searchParams;
  const [users, orgs] = await Promise.all([listUsers(s.ctx, q), listOrgs(s.ctx)]);
  const roleOptions = Object.entries(ROLES).filter(([k]) => k !== "super_admin");
  return (
    <>
      <h1>Users</h1>
      {can(s.principal, "user.invite") && (
        <Card title="Invite a user">
          <ActionForm action={inviteAction} submit="Send invitation" className="grid gap-3 md:grid-cols-2">
            <Field label="Name"><input name="name" required className={inputCls} /></Field>
            <Field label="Email"><input name="email" type="email" required className={inputCls} /></Field>
            <Field label="Organisation">
              <select name="orgId" required className={inputCls}>
                {orgs.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.type})</option>)}
              </select>
            </Field>
            <Field label="Role" hint="Privileged roles go to a second person for approval before the invitation is sent.">
              <select name="roleKey" required className={inputCls}>
                {roleOptions.map(([k, r]) => <option key={k} value={k}>{r.name} ({r.orgType}){r.privileged ? " · privileged" : ""}</option>)}
              </select>
            </Field>
            <Field label="Reason (needed for privileged roles)"><input name="reason" className={inputCls} /></Field>
          </ActionForm>
        </Card>
      )}
      <Card title={`${users.length} users`} actions={
        <form className="flex gap-2"><input name="q" defaultValue={q} placeholder="Search name or email" className={inputCls} /></form>
      }>
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Second factor</th><th>Status</th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td><Link className="text-blue-700 underline" href={`/admin/users/${u.id}`}>{u.name}</Link></td>
                <td>{u.email}</td>
                <td className="space-y-0.5">{u.memberships.map((m) => <div key={m.id} className="text-xs">{ROLES[m.roleKey as keyof typeof ROLES]?.name ?? m.roleKey} · {m.orgName}</div>)}</td>
                <td>{u.twoFactorEnabled ? <Badge tone="green">App</Badge> : null} {u.hasPasskey ? <Badge tone="green">Passkey</Badge> : null} {!u.twoFactorEnabled && !u.hasPasskey && <Badge tone="amber">None</Badge>}</td>
                <td>{u.status === "active" ? (u.lockedUntil && new Date(u.lockedUntil) > new Date() ? <Badge tone="red">Locked</Badge> : <Badge tone="green">Active</Badge>) : <Badge tone="red">Deactivated</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
