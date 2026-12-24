/**
 * Phase 1 gate: runs synthetic deals end to end through the real services (lead to monitoring, every
 * stage gate, mandate letter, onboarding, data, memo, approval, matching, NDA, commitment, term sheet,
 * closing, disbursement, fee invoice, covenants, quarterly figures), then checks each deal's outcome
 * and the audit chain. Never on production data.
 *   DATABASE_URL=... tsx scripts/phase1-deals.ts [--deals 10] [--parallel 1]
 */
import { and, eq } from "drizzle-orm";
import { verifyAuditChain } from "@msme/audit";
import { borrowerSubmissions, closeDb, covenants, getDb, invoices, workflowInstances } from "@msme/db";
import { runDemoDeal } from "./demo-memo";

const arg = (name: string, dflt: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
if (process.env.APP_ENV === "production") throw new Error("Run the gate on staging or a local copy, not production");
const n = arg("deals", 10);
const parallel = Math.max(1, arg("parallel", 1));
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
const results: { deal: string; seconds: number; state: string; invoice: boolean; covenants: number; submissions: number; error?: string }[] = [];

async function one(i: number) {
  const name = `Gate deal ${String(i + 1).padStart(2, "0")} ${stamp} (synthetic)`;
  const started = Date.now();
  try {
    const deal = await runDemoDeal({ name, amountRupees: 20_000_000 + (i % 10) * 2_000_000, collateral: 60_000_000 + (i % 10) * 5_000_000, toRoom: true, toClosing: true, toMonitoring: true });
    const db = getDb();
    const [w] = await db.select().from(workflowInstances).where(and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deal.id)));
    const [inv] = await db.select().from(invoices).where(eq(invoices.dealId, deal.id));
    const cov = await db.select().from(covenants).where(eq(covenants.dealId, deal.id));
    const subs = await db.select().from(borrowerSubmissions).where(eq(borrowerSubmissions.dealId, deal.id));
    results.push({ deal: deal.code, seconds: (Date.now() - started) / 1000, state: w!.state, invoice: !!inv, covenants: cov.length, submissions: subs.length });
  } catch (e) {
    results.push({ deal: name, seconds: (Date.now() - started) / 1000, state: "failed", invoice: false, covenants: 0, submissions: 0, error: e instanceof Error ? e.message : String(e) });
  }
}

const t0 = Date.now();
for (let i = 0; i < n; i += parallel) await Promise.all(Array.from({ length: Math.min(parallel, n - i) }, (_, k) => one(i + k)));
const breaks = await getDb().transaction((tx) => verifyAuditChain(tx));
const passed = results.filter((r) => r.state === "monitoring" && r.invoice && r.covenants >= 2 && r.submissions === 2);
const secs = results.map((r) => r.seconds).sort((a, b) => a - b);
console.table(results);
console.log(JSON.stringify({ level: passed.length === n && breaks.length === 0 ? "info" : "error", msg: "phase 1 gate run", deals: n, parallel, passed: passed.length, auditChainBreaks: breaks.length, totalSeconds: (Date.now() - t0) / 1000, medianDealSeconds: secs[Math.floor(secs.length / 2)], slowestDealSeconds: secs[secs.length - 1] }));
if (passed.length !== n || breaks.length) process.exitCode = 1;
await closeDb();
