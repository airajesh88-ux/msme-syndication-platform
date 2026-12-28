import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { listPartners } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, Field, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { onboardPartnerAction, partnerStatusAction } from "./actions";

const tone = { active: "green", pending_agreement: "amber", suspended: "red" } as const;
const label = { active: "Active", pending_agreement: "Waiting for agreement", suspended: "Paused" } as const;

export default async function PartnersPage() {
  const s = await requireSession();
  const canManage = hasPermissionInActiveOrg(s.principal, "partner.manage");
  if (s.principal.activeOrgType !== "platform" || !(canManage || hasPermissionInActiveOrg(s.principal, "partner.view"))) notFound();
  const { rows, partnerOrgsWithout } = await listPartners(s.ctx);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Referral partners</h1>
        <p className="text-sm text-slate-600">A partner can refer leads once it accepts its referral agreement in the partner portal. Partners see only their own referrals and their status. Invite partner users from Admin, Invitations.</p>
        <Card>
          {rows.length === 0 ? <p className="text-sm text-slate-600">No partners yet.</p> : (
            <table>
              <thead><tr><th>Partner</th><th>Code</th><th>Fee</th><th>Referrals</th><th>Status</th>{canManage && <th>Change</th>}</tr></thead>
              <tbody>
                {rows.map(({ partner, orgName, leadCount, converted }) => (
                  <tr key={partner.id}>
                    <td><Link className="text-blue-700 underline" href={`/staff/partners/${partner.id}`}>{orgName}</Link></td>
                    <td><code>{partner.code}</code></td>
                    <td>{(partner.feeBps / 100).toFixed(2)}%</td>
                    <td>{leadCount} referred, {converted} became deals</td>
                    <td><Badge tone={tone[partner.status as keyof typeof tone] ?? "slate"}>{label[partner.status as keyof typeof label] ?? partner.status}</Badge></td>
                    {canManage && <td>
                      {partner.status !== "pending_agreement" && (
                        <ActionForm action={partnerStatusAction} submit={partner.status === "active" ? "Pause" : "Resume"} submitClassName={btnSecondaryCls} className="flex flex-wrap gap-2">
                          <input type="hidden" name="partnerId" value={partner.id} />
                          <input type="hidden" name="status" value={partner.status === "active" ? "suspended" : "active"} />
                          <input name="reason" required minLength={5} placeholder="Reason" aria-label="Reason" className={`${inputCls} w-48`} />
                        </ActionForm>
                      )}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {canManage && <Card title="Add a partner">
          <ActionForm action={onboardPartnerAction} submit="Add partner" className="grid gap-3 md:grid-cols-3">
            <Field label="Organisation">
              <select name="orgId" className={inputCls} defaultValue="new">
                <option value="new">A new partner organisation</option>
                {partnerOrgsWithout.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </Field>
            <Field label="New organisation's name"><input name="newOrgName" placeholder="Synthetic names only" className={inputCls} /></Field>
            <Field label="Referral fee (basis points)" hint="Blank uses the default in Configuration; 25 = 0.25%"><input name="feeBps" type="number" min={0} max={500} className={inputCls} /></Field>
          </ActionForm>
        </Card>}
      </div>
    </AppShell>
  );
}
