import { can } from "@msme/authz";
import { searchAudit } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";
import { verifyChainAction } from "../actions";

type Search = { action?: string; entityType?: string; entityId?: string; actorUserId?: string; from?: string; to?: string; beforeSeq?: string };

export default async function AuditPage({ searchParams }: { searchParams: Promise<Search> }) {
  const s = await requireSection("audit");
  const sp = await searchParams;
  const filters = Object.fromEntries(Object.entries(sp).filter(([, v]) => v)) as Search;
  const rows = await searchAudit(s.ctx, { ...filters, limit: 100 });
  const qs = new URLSearchParams(filters as Record<string, string>).toString();
  const last = rows.at(-1);
  return (
    <>
      <h1>Audit log</h1>
      <p className="text-sm text-slate-600">Append-only. Each event stores a SHA-256 hash of its contents and the previous event's hash, so any edit or deletion breaks the chain.</p>
      <div className="flex flex-wrap gap-2">
        {can(s.principal, "audit.verify") && <ActionForm action={verifyChainAction} submit="Verify hash chain now" submitClassName={btnSecondaryCls} />}
        {s.principal.memberships.some((m) => s.principal.rolePermissions.get(m.roleKey)?.has("audit.export")) && (
          <a className={btnSecondaryCls} href={`/api/admin/audit-export?${qs}`}>Export CSV (needs second factor)</a>
        )}
      </div>
      {can(s.principal, "audit.read") && (
        <Card title="Inspection pack">
          <p className="mb-2 text-sm text-slate-600">A dated, read-only extract for a regulator or outside auditor: credit decisions, complaints, exceptions, how often staff opened borrower data, and a fresh check of the audit chain. Up to a year at a time; each pack is recorded.</p>
          <form action="/api/compliance/inspection-pack" method="get" className="flex flex-wrap items-end gap-2">
            <Field label="From"><input type="date" name="from" required className={inputCls} /></Field>
            <Field label="To"><input type="date" name="to" required className={inputCls} /></Field>
            <button type="submit" className={btnSecondaryCls}>Download inspection pack</button>
          </form>
        </Card>
      )}
      <Card title="Search">
        <form className="grid gap-3 md:grid-cols-3">
          <Field label="Action starts with"><input name="action" defaultValue={sp.action} placeholder="auth.sign_in" className={inputCls} /></Field>
          <Field label="Entity type"><input name="entityType" defaultValue={sp.entityType} placeholder="user, membership, config" className={inputCls} /></Field>
          <Field label="Entity id"><input name="entityId" defaultValue={sp.entityId} className={inputCls} /></Field>
          <Field label="Actor user id"><input name="actorUserId" defaultValue={sp.actorUserId} className={inputCls} /></Field>
          <Field label="From"><input name="from" type="date" defaultValue={sp.from} className={inputCls} /></Field>
          <Field label="To"><input name="to" type="date" defaultValue={sp.to} className={inputCls} /></Field>
          <button className={btnSecondaryCls}>Search</button>
        </form>
      </Card>
      <Card>
        <table className="text-xs">
          <thead><tr><th>#</th><th>When</th><th>Action</th><th>Entity</th><th>Actor</th><th>Details</th><th>Hash</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.seq}>
                <td>{r.seq}</td>
                <td className="whitespace-nowrap">{fmtDate(r.occurredAt)}</td>
                <td><code>{r.action}</code></td>
                <td>{r.entityType}{r.entityId ? <div className="text-slate-500">{r.entityId.slice(0, 13)}</div> : null}</td>
                <td className="text-slate-500">{r.actorUserId?.slice(0, 13) ?? "system"}</td>
                <td className="max-w-xs"><details><summary className="cursor-pointer">view</summary><pre className="overflow-auto">{JSON.stringify({ before: r.before, after: r.after, ip: r.ip }, null, 2)}</pre></details></td>
                <td className="font-mono text-slate-500">{r.hash.slice(0, 10)}…</td>
              </tr>
            ))}
          </tbody>
        </table>
        {last && rows.length === 100 && <a className="mt-2 inline-block text-sm text-blue-700 underline" href={`/admin/audit?${new URLSearchParams({ ...(filters as Record<string, string>), beforeSeq: String(last.seq) })}`}>Older events</a>}
      </Card>
    </>
  );
}
