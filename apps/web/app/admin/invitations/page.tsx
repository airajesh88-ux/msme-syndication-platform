import { ROLES } from "@msme/authz";
import { listInvitations } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { revokeInvitationAction } from "../actions";

export default async function InvitationsPage() {
  const s = await requireSession();
  const rows = await listInvitations(s.ctx);
  const state = (r: (typeof rows)[number]) =>
    r.revokedAt ? <Badge>Withdrawn</Badge> : r.acceptedAt ? <Badge tone="green">Accepted</Badge> : new Date(r.expiresAt) < new Date() ? <Badge tone="amber">Expired</Badge> : <Badge tone="blue">Open</Badge>;
  return (
    <>
      <h1>Invitations</h1>
      <p className="text-sm text-slate-600">Invitations work once and expire after 72 hours. Only a hash of each link is stored.</p>
      <Card>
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
                    <ActionForm action={revokeInvitationAction} submit="Withdraw" submitClassName={btnSecondaryCls}>
                      <input type="hidden" name="id" value={r.id} />
                    </ActionForm>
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
