/**
 * Load test of the key screens. Signs in one user per role below (enrolling the authenticator where
 * the role needs it, so run it against local or staging data with second factors reset), then keeps
 * CONCURRENCY virtual users requesting each role's key pages for DURATION seconds, and reports
 * latency percentiles, throughput and errors. Synthetic data only; never point it at production.
 *
 *   BASE_URL=http://localhost:3000 DATABASE_URL=... CONCURRENCY=20 DURATION=60 tsx scripts/load-test.ts
 */
import pg from "pg";
import { BASE, Client, totp } from "./lib/http-client";

process.env.CLIENT_NAME ??= "load-test";
if (/vercel\.app|msme/.test(BASE) && !process.env.I_UNDERSTAND_THIS_IS_NOT_PRODUCTION) throw new Error("Refusing to load-test a hosted address without I_UNDERSTAND_THIS_IS_NOT_PRODUCTION=1");
const PW = process.env.SEED_PASSWORD ?? "Synthetic-Pass-2026!";
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 20);
const DURATION = Number(process.env.DURATION ?? 60);
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const one = async (q: string) => ((await db.query(q)).rows[0] as { id: string } | undefined)?.id;

async function main() {
  const deal = await one(`select d.id from deals d join workflow_instances w on w.entity_id = d.id where w.state = 'monitoring' order by d.created_at limit 1`);
  const roomDeal = await one(`select deal_id as id from deal_lenders where status = 'nda_signed' order by created_at limit 1`);
  const FLOWS: { email: string; pages: string[] }[] = [
    { email: "rm@arranger.example.test", pages: ["/staff", "/staff/deals", `/staff/deals/${deal}`, "/staff/leads", "/tasks"] },
    { email: "analyst@arranger.example.test", pages: [`/staff/deals/${deal}/underwriting`, `/staff/deals/${deal}/data`, `/staff/deals/${deal}/memo`, "/tasks"] },
    { email: "portfolio@arranger.example.test", pages: [`/staff/deals/${deal}/monitoring`, "/staff/mis"] },
    { email: "head@arranger.example.test", pages: ["/staff/mis", "/staff/deals", `/staff/deals/${deal}/memo`] },
    { email: "owner@castings.example.test", pages: ["/borrower", "/borrower/monitoring", "/borrower/invoices", "/tasks"] },
    { email: "lender.credit@bank.example.test", pages: ["/lender/deals", `/lender/deals/${roomDeal}`, "/lender/portfolio"] },
  ];

  const clients: { c: Client; pages: string[] }[] = [];
  let ip = 0;
  for (const f of FLOWS) {
    const c = new Client(`203.0.113.${++ip}`);
    const s = await c.req("/api/auth/sign-in/email", { body: { email: f.email, password: PW } });
    if (s.status !== 200 || JSON.parse(s.text).twoFactorRedirect) throw new Error(`${f.email}: could not sign in (status ${s.status}); reset second factors on this copy first`);
    const home = await c.req("/");
    if (/security\/setup/.test(home.location ?? "") || /security\/setup/.test(home.text)) {
      const en = await c.req("/api/auth/two-factor/enable", { body: { password: PW } });
      const secret = new URL(JSON.parse(en.text).totpURI as string).searchParams.get("secret")!;
      await c.req("/api/auth/two-factor/verify-totp", { body: { code: totp(secret) } });
    }
    clients.push({ c, pages: f.pages });
  }

  const samples: { page: string; ms: number; ok: boolean }[] = [];
  const end = Date.now() + DURATION * 1000;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async (_, v) => {
      const { c, pages } = clients[v % clients.length]!;
      let i = v;
      while (Date.now() < end) {
        const page = pages[i++ % pages.length]!;
        const r = await c.req(page);
        samples.push({ page: page.replace(/[0-9a-f-]{36}/, ":id"), ms: r.ms, ok: r.status === 200 });
      }
    }),
  );
  await db.end();

  const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] ?? 0;
  const all = samples.map((s) => s.ms).sort((a, b) => a - b);
  const byPage = [...new Set(samples.map((s) => s.page))].map((page) => {
    const xs = samples.filter((s) => s.page === page).map((s) => s.ms).sort((a, b) => a - b);
    return { page, requests: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), errors: samples.filter((s) => s.page === page && !s.ok).length };
  });
  console.table(byPage.sort((a, b) => b.p95 - a.p95));
  const errors = samples.filter((s) => !s.ok).length;
  console.log(JSON.stringify({ level: errors ? "error" : "info", msg: "load test", base: BASE, concurrency: CONCURRENCY, seconds: DURATION, requests: samples.length, perSecond: Math.round(samples.length / DURATION), p50: pct(all, 50), p95: pct(all, 95), p99: pct(all, 99), errors }));
  if (errors) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
