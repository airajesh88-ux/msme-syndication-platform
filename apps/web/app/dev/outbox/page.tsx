import { timingSafeEqual } from "node:crypto";
import { notFound } from "next/navigation";
import { desc } from "drizzle-orm";
import { devOutbox, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { Card, fmtDate } from "@/components/ui";

/** Synthetic mail and SMS sink, only while no real provider is connected and data is synthetic. */
export default async function Outbox({ searchParams }: { searchParams: Promise<{ key?: string; to?: string }> }) {
  const { key, to } = await searchParams;
  const expected = process.env.DEV_OUTBOX_KEY;
  if (!expected || !key || key.length !== expected.length || !timingSafeEqual(Buffer.from(key), Buffer.from(expected))) notFound();
  const rows = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select().from(devOutbox).orderBy(desc(devOutbox.createdAt)).limit(100));
  const filtered = to ? rows.filter((r) => r.recipient === to.toLowerCase()) : rows;
  return (
    <main className="mx-auto max-w-4xl p-6">
      <h1>Synthetic outbox</h1>
      <p className="mb-4 text-sm text-slate-600">Emails and texts the platform would have sent. Turned off when a real provider is connected.</p>
      <Card>
        <table className="text-sm">
          <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Body</th></tr></thead>
          <tbody>{filtered.map((r) => <tr key={r.id}><td className="whitespace-nowrap">{fmtDate(r.createdAt)}</td><td>{r.recipient}</td><td>{r.subject}</td><td><pre className="whitespace-pre-wrap text-xs" data-testid="outbox-body">{r.body}</pre></td></tr>)}</tbody>
        </table>
      </Card>
    </main>
  );
}
