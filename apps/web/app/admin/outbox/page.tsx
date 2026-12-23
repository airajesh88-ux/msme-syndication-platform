import { desc } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { actorOf } from "@msme/core";
import { devOutbox, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { Card, fmtDate } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";

/** Synthetic outbox inside the console, so invitations and email codes can be tested on the PoC. */
export default async function OutboxPage() {
  const s = await requireSection("outbox");
  const rows = await withTenant(SYSTEM_CONTEXT, async (tx) => {
    await writeAudit(tx, actorOf(s.ctx), { action: "outbox.viewed", entityType: "outbox" });
    return tx.select().from(devOutbox).orderBy(desc(devOutbox.createdAt)).limit(100);
  });
  return (
    <>
      <h1>Test email outbox</h1>
      <p className="text-sm text-slate-600">No email or text provider is connected yet, so messages the platform would send land here. Each visit is logged.</p>
      <Card title={`${rows.length} most recent`}>
        {rows.length === 0 && <p className="text-sm text-slate-600">Nothing sent yet.</p>}
        <table className="text-sm">
          <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Message</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}><td className="whitespace-nowrap">{fmtDate(r.createdAt)}</td><td>{r.recipient}</td><td>{r.subject}</td><td><pre className="whitespace-pre-wrap text-xs">{r.body}</pre></td></tr>)}</tbody>
        </table>
      </Card>
    </>
  );
}
