import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { LENDER_STATUS_LABELS, LENDER_TYPES, listLenders } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, Field, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { onboardLenderAction } from "./actions";

const statusTone = (s: string) => (s === "active" ? "green" : s === "suspended" ? "red" : "amber");

export default async function LendersPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "lender.view")) notFound();
  const { rows, lenderOrgsWithout } = await listLenders(s.ctx);
  const canManage = hasPermissionInActiveOrg(s.principal, "lender.manage");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Lenders</h1>
        <p className="text-sm text-slate-600">A lender sees no deal until its entity and a signatory are verified and the signatory has signed the fee and non-circumvention agreement. Requirement profile changes apply only after a checker approves them.</p>
        <Card>
          {rows.length === 0 ? <p className="text-sm text-slate-600">No lenders yet.</p> : (
            <table>
              <thead><tr><th>Lender</th><th>Code</th><th>Type</th><th>Status</th><th>Profile</th></tr></thead>
              <tbody>
                {rows.map(({ lender, orgName, activeVersion, pendingVersion }) => (
                  <tr key={lender.id}>
                    <td><Link className="text-blue-700 underline" href={`/staff/lenders/${lender.id}`}>{orgName}</Link></td>
                    <td><code>{lender.code}</code></td>
                    <td>{LENDER_TYPES[lender.lenderType as keyof typeof LENDER_TYPES] ?? lender.lenderType}</td>
                    <td><Badge tone={statusTone(lender.status)}>{LENDER_STATUS_LABELS[lender.status] ?? lender.status}</Badge></td>
                    <td>{activeVersion ? `Version ${activeVersion}` : "None yet"}{pendingVersion ? <> · <Badge tone="amber">Version {pendingVersion} to check</Badge></> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {canManage && (
          <Card title="Add a lender">
            <ActionForm action={onboardLenderAction} submit="Add lender" className="grid gap-3 md:grid-cols-4">
              <Field label="Organisation">
                <select name="orgId" className={inputCls} defaultValue="new">
                  <option value="new">A new lender organisation</option>
                  {lenderOrgsWithout.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
              </Field>
              <Field label="New organisation's name"><input name="newOrgName" placeholder="Synthetic names only" className={inputCls} /></Field>
              <Field label="Type"><select name="lenderType" className={inputCls}>{Object.entries(LENDER_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              <Field label="Fee from the lender (basis points)" hint="Blank uses the default in Configuration"><input name="feeBps" type="number" min={0} max={500} className={inputCls} /></Field>
            </ActionForm>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
