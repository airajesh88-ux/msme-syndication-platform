/**
 * Signs in as every synthetic user against a running server, completes authenticator
 * enrolment where the role requires it, then opens every screen and records the outcome
 * and time. Synthetic data only.
 *
 *   BASE_URL=http://localhost:3000 SEED_PASSWORD=... DATABASE_URL=... tsx scripts/role-walkthrough.ts
 */
import pg from "pg";
import { BASE, Client, totp } from "./lib/http-client";
const PW = process.env.SEED_PASSWORD ?? "Synthetic-Pass-2026!";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const PAGES = [
  "/", "/staff", "/lender", "/borrower", "/partner", "/agency", "/security",
  "/admin", "/admin/users", "/admin/users/:id", "/admin/orgs", "/admin/invitations", "/admin/approvals",
  "/admin/roles", "/admin/config", "/admin/flags", "/admin/audit", "/admin/security", "/admin/health",
  "/admin/controls", "/admin/exceptions", "/admin/kris", "/staff/deals", "/staff/deals/:deal", "/tasks",
  "/staff/leads", "/staff/leads/:lead", "/staff/partners", "/borrower/mandates",
  "/borrower/company", "/borrower/consents", "/borrower/documents", "/admin/consents",
  "/lender", "/lender/onboarding", "/lender/profile", "/staff/lenders", "/staff/lenders/:lender", "/staff/deals/:deal/data", "/staff/deals/:deal/underwriting", "/agency", "/staff/deals/:approval/memo", "/staff/deals/:room/room", "/borrower/lenders", "/lender/deals", "/staff/deals/:closing/closing", "/staff/finance", "/borrower/invoices", "/lender/deals/:closing", "/staff/deals/:monitored/monitoring", "/staff/compliance", "/staff/mis", "/borrower/monitoring", "/grievances", "/lender/portfolio",
];

function verdict(r: { status: number; location: string | null; text: string }) {
  if (r.status >= 300 && r.status < 400) return `→ ${r.location?.replace(BASE, "")}`;
  if (r.status === 404) return "not found";
  if (r.status >= 500 || /Application error|Internal Server Error|digest/i.test(r.text)) return `ERROR ${r.status}`;
  // RSC soft redirects (redirect() in a server component) render a meta refresh / NEXT_REDIRECT.
  const m = r.text.match(/NEXT_REDIRECT;[a-z]+;([^;"\\]+)/);
  if (m) return `→ ${m[1]}`;
  return `ok ${r.status}`;
}

async function main() {
  const users = (
    await db.query(
      `select u.id, u.email, m.role_key from auth_user u join memberships m on m.user_id = u.id
       where u.email like '%.example.test' order by m.role_key`,
    )
  ).rows as { id: string; email: string; role_key: string }[];
  const anyUserId = users[0]!.id;
  const anyLenderId = ((await db.query(`select id from lenders order by code limit 1`)).rows[0] as { id: string } | undefined)?.id ?? "00000000-0000-0000-0000-000000000000";
  const anyLeadId = ((await db.query(`select id from leads order by created_at limit 1`)).rows[0] as { id: string } | undefined)?.id ?? "00000000-0000-0000-0000-000000000000";
  const anyDealId = ((await db.query(`select id from deals order by created_at limit 1`)).rows[0] as { id: string } | undefined)?.id ?? "00000000-0000-0000-0000-000000000000";
  const approvalDealId = ((await db.query(`select d.id from deals d join workflow_instances w on w.entity_id = d.id where w.state = 'in_approval' order by d.created_at limit 1`)).rows[0] as { id: string } | undefined)?.id ?? anyDealId;
  const roomDealId = ((await db.query(`select deal_id as id from deal_lenders order by created_at limit 1`)).rows[0] as { id: string } | undefined)?.id ?? anyDealId;
  const monitoredDealId = ((await db.query(`select d.id from deals d join workflow_instances w on w.entity_id = d.id where w.state = 'monitoring' limit 1`)).rows[0] as { id: string } | undefined)?.id ?? anyDealId;
  const closingDealId = ((await db.query(`select d.id from deals d join workflow_instances w on w.entity_id = d.id where w.state = 'closing' limit 1`)).rows[0] as { id: string } | undefined)?.id ?? anyDealId;
  let i = 0;
  const rows: string[] = [];
  const slow: string[] = [];
  for (const u of users) {
    const c = new Client(`198.51.100.${++i}`);
    const s = await c.req("/api/auth/sign-in/email", { body: { email: u.email, password: PW } });
    if (s.status !== 200) {
      rows.push(`${u.role_key} ${u.email}: sign-in failed ${s.status} ${s.text.slice(0, 120)}`);
      continue;
    }
    const signin = JSON.parse(s.text);
    let mfa = "none";
    if (signin.twoFactorRedirect) {
      rows.push(`${u.role_key}: already enrolled, skipped`);
      continue;
    }
    // Where the role requires an authenticator, the app sends the user to /security/setup.
    const home = await c.req("/");
    const firstStop = verdict(home);
    if (/security\/setup/.test(firstStop) || /security\/setup/.test(home.text)) {
      const en = await c.req("/api/auth/two-factor/enable", { body: { password: PW } });
      const uri = JSON.parse(en.text).totpURI as string;
      const secret = new URL(uri).searchParams.get("secret")!;
      const v = await c.req("/api/auth/two-factor/verify-totp", { body: { code: totp(secret) } });
      mfa = v.status === 200 ? "enrolled" : `enrol failed ${v.status} ${v.text.slice(0, 80)}`;
    }
    const out: string[] = [];
    for (const p of PAGES) {
      const path = p.replace(":id", anyUserId).replace(":deal", anyDealId).replace(":lead", anyLeadId).replace(":lender", anyLenderId).replace(":approval", approvalDealId).replace(":room", roomDealId).replace(":closing", closingDealId).replace(":monitored", monitoredDealId);
      const r = await c.req(path);
      // DUMP=<text in the path> writes matching pages to /tmp for a closer look.
      if (process.env.DUMP && p.includes(process.env.DUMP)) (await import("node:fs")).writeFileSync(`/tmp/dump-${u.role_key}.html`, r.text);
      const v = verdict(r);
      out.push(`${p}=${v}(${r.ms}ms)`);
      if (r.ms > 800) slow.push(`${u.role_key} ${p} ${r.ms}ms`);
    }
    rows.push(`${u.role_key} [first stop ${firstStop}, mfa ${mfa}]\n  ${out.join("\n  ")}`);
  }
  console.log(rows.join("\n"));
  console.log("\nSLOW (>800ms):\n" + (slow.join("\n") || "none"));
  await db.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
