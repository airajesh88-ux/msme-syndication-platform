import { ROLES } from "@msme/authz";
import { listInvitations, listInviteTargets } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { inviteAction, resendInvitationAction, revokeInvitationAction } from "../actions";

export default async function InvitationsPage() {
  const s = await requireSection("invitations");
  const [rows, targets] = await Promise.all([listInvitations(s.ctx), listInviteTargets(s.ctx)]);
  const state = (r: (typeof rows)[number]) =>
    r.revokedAt ? <Badge>Withdrawn</Badge> : r.acceptedAt ? <Badge tone="green">Accepted</Badge> : new Date(r.expiresAt) < new Date() ? <Badge tone="amber">Expired</Badge> : <Badge tone="blue">Open</Badge>;
  return (
    <>
      <h1>Invitations</h1>
      <p className="text-sm text-slate-600">Invitations work once and expire after 72 hours; use Send again for a fresh link if one expires or goes astray. Only a hash of each link is stored. Borrowers, lenders and referral partners can also sign up themselves from the sign-in page; staff review those under Sign-ups.</p>
      {targets.orgs.length > 0 && (
        <Card title="Invite someone">
          <ActionForm action={inviteAction} submit="Send invitation" className="grid gap-3 md:grid-cols-2">
            <Field label="Name"><input name="name" required className={inputCls} /></Field>
            <Field label="Email"><input name="email" type="email" required className={inputCls} /></Field>
            <Field label="Organisation">
              <select name="orgId" required className={inputCls}>
                {targets.orgs.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.type})</option>)}
              </select>
            </Field>
            <Field label="Role" hint="Privileged roles go to a second person for approval before the invitation is sent.">
              <select name="roleKey" required className={inputCls}>
                {targets.roles.map((r) => <option key={r.key} value={r.key}>{r.name} ({r.orgType}){r.privileged ? " · privileged" : ""}</option>)}
              </select>
            </Field>
            <Field label="Reason (needed for privileged roles)"><input name="reason" className={inputCls} /></Field>
          </ActionForm>
        </Card>
      )}
      <Card title={`${rows.length} invitations`}>
        {rows.length === 0 && <p className="text-sm text-slate-600">No invitations yet.</p>}
        <table>
          <thead><tr><th>Person</th><th>Organisation</th><th>Role</th><th>Sent</th><th>Expires</th><th>State</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}<div className="text-xs text-slate-500">{r.email}</div></td>
                <td>{r.orgName}</td>
                <td>{ROLES[r.roleKey as keyof typeof ROLES]?.name ?? r.roleKey}</td>
                <td>{fmtDate(r.createdAt)}</td>
                <td>{fmtDate(r.expiresAt)}</td>
                <td>{state(r)}</td>
                <td>
                  {!r.acceptedAt && !r.revokedAt && (
                    <div className="flex gap-2">
                      <ActionForm action={resendInvitationAction} submit="Send again" submitClassName={btnSecondaryCls}>
                        <input type="hidden" name="id" value={r.id} />
                      </ActionForm>
                      <ActionForm action={revokeInvitationAction} submit="Withdraw" submitClassName={btnSecondaryCls}>
                        <input type="hidden" name="id" value={r.id} />
                      </ActionForm>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
