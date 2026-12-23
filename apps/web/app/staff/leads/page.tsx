import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { listLeads, TURNOVER_BANDS } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { createLeadAction } from "./actions";
import { LEAD_STATUS, SECTORS, leadTone } from "./labels";

export default async function LeadsPage({ searchParams }: { searchParams: Promise<{ status?: string; mine?: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "lead.manage")) notFound();
  const { status, mine } = await searchParams;
  const rows = await listLeads(s.ctx, { status: status && status in LEAD_STATUS ? status : undefined, mine: mine === "1" });
  const waiting = rows.filter((r) => !r.ownerUserId && r.status !== "rejected" && r.status !== "converted").length;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Leads</h1>
        <p className="text-sm text-slate-600">{waiting > 0 ? `${waiting} referred lead${waiting > 1 ? "s" : ""} waiting for a relationship manager. ` : ""}A lead becomes a deal once it passes the credit policy checklist.</p>
        <form className="flex flex-wrap items-end gap-2" method="get">
          <Field label="Status">
            <select name="status" defaultValue={status ?? ""} className={inputCls}>
              <option value="">All</option>
              {Object.entries(LEAD_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="mine" value="1" defaultChecked={mine === "1"} /> Only mine</label>
          <button className="rounded-md border border-slate-300 px-3 py-2 text-sm">Show</button>
        </form>
        <Card>
          {rows.length === 0 ? <p className="text-sm text-slate-600">No leads here.</p> : (
            <table>
              <thead><tr><th>Lead</th><th>Amount</th><th>Source</th><th>Owner</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td><Link className="text-blue-700 underline" href={`/staff/leads/${l.id}`}>{l.code}</Link> {l.companyName}<div className="text-xs text-slate-500">{l.sector} · {fmtDate(l.createdAt)}</div></td>
                    <td>{fmtPaise(l.requestedAmountPaise)}</td>
                    <td className="text-xs">{l.source === "partner" ? <>Partner {l.partnerCode}<div>{l.partnerName}</div></> : "Direct"}</td>
                    <td className="text-xs">{l.ownerName ?? <Badge tone="amber">waiting</Badge>}</td>
                    <td><Badge tone={leadTone(l.status)}>{LEAD_STATUS[l.status] ?? l.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="New lead">
          <ActionForm action={createLeadAction} submit="Add lead" className="grid gap-3 md:grid-cols-2">
            <Field label="Company"><input name="companyName" required minLength={2} className={inputCls} /></Field>
            <Field label="Contact person"><input name="contactName" required minLength={2} className={inputCls} /></Field>
            <Field label="Contact email (optional)"><input name="contactEmail" type="email" className={inputCls} /></Field>
            <Field label="Contact phone (optional)" hint="Stored encrypted"><input name="contactPhone" inputMode="tel" className={inputCls} /></Field>
            <Field label="City (optional)"><input name="city" className={inputCls} /></Field>
            <Field label="Sector"><select name="sector" className={inputCls}>{SECTORS.map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Annual turnover"><select name="turnoverBand" className={inputCls}>{TURNOVER_BANDS.map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Amount needed (₹, whole rupees)"><input name="requestedAmountRupees" required inputMode="numeric" pattern="[0-9]+" className={inputCls} /></Field>
            <Field label="Purpose (optional)"><input name="purpose" className={inputCls} /></Field>
          </ActionForm>
        </Card>
      </div>
    </AppShell>
  );
}
