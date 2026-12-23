import { can } from "@msme/authz";
import { listOrgs } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, Field, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { createOrgAction, orgStatusAction } from "../actions";

export default async function OrgsPage() {
  const s = await requireSection("orgs");
  const orgs = await listOrgs(s.ctx);
  return (
    <>
      <h1>Organisations</h1>
      {can(s.principal, "org.create") && (
        <Card title="Add an organisation">
          <ActionForm action={createOrgAction} submit="Create" className="grid gap-3 md:grid-cols-3">
            <Field label="Name"><input name="name" required className={inputCls} /></Field>
            <Field label="Type">
              <select name="type" className={inputCls}>{["borrower", "lender", "partner", "agency"].map((t) => <option key={t}>{t}</option>)}</select>
            </Field>
          </ActionForm>
        </Card>
      )}
      <Card>
        <table>
          <thead><tr><th>Name</th><th>Type</th><th>Members</th><th>Status</th><th /></tr></thead>
          <tbody>
            {orgs.map((o) => (
              <tr key={o.id}>
                <td>{o.name} {o.isSynthetic && <Badge>synthetic</Badge>}</td>
                <td>{o.type}</td>
                <td>{o.members}</td>
                <td>{o.status === "active" ? <Badge tone="green">Active</Badge> : <Badge tone="red">Suspended</Badge>}</td>
                <td>
                  {o.type !== "platform" && can(s.principal, "org.update") && (
                    <ActionForm action={orgStatusAction} submit={o.status === "active" ? "Suspend" : "Reactivate"} submitClassName={btnSecondaryCls} className="flex gap-2">
                      <input type="hidden" name="orgId" value={o.id} />
                      <input type="hidden" name="status" value={o.status === "active" ? "suspended" : "active"} />
                      <input name="reason" required minLength={5} placeholder="Reason" className={inputCls} />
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
