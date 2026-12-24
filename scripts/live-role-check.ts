/**
 * Live role check: signs in as every synthetic test account on a running deployment, opens the
 * screens each role uses, and reports what each one shows. Needs no database access.
 *
 * Accounts whose role requires an authenticator get one set up for the run and removed again at the
 * end, so the owner can still enrol their own app afterwards. An account that already has an
 * authenticator is reported and skipped, because its codes live on someone's phone.
 *
 * Never prints the password or an authenticator secret.
 *
 *   BASE_URL=https://msme-syndication-platform.vercel.app SEED_PASSWORD=... tsx scripts/live-role-check.ts
 */
import { BASE, Client as BaseClient, totp } from "./lib/http-client";

// The live app allows about 100 requests a minute from one address, and 10 sign-ins. A run from
// GitHub comes from one address, so pace every request and wait out a refusal instead of failing.
let lastAt = 0;
class Client extends BaseClient {
  override async req(path: string, init: { method?: string; body?: unknown } = {}) {
    for (let attempt = 0; ; attempt++) {
      const wait = lastAt + 800 - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastAt = Date.now();
      const r = await super.req(path, init);
      if (r.status !== 429 || attempt >= 3) return r;
      await new Promise((res) => setTimeout(res, 65_000));
    }
  }
}

const PW = process.env.SEED_PASSWORD;
if (!PW) {
  console.error("SEED_PASSWORD is not set. Add the PROD_SEED_PASSWORD secret in GitHub (Settings, Secrets and variables, Actions).");
  process.exit(2);
}

type Group = "staff" | "lender" | "borrower" | "partner" | "agency";
const ACCOUNTS: { email: string; role: string; group: Group }[] = [
  { email: "admin@arranger.example.test", role: "Platform admin", group: "staff" },
  { email: "admin2@arranger.example.test", role: "Platform admin (second)", group: "staff" },
  { email: "rm@arranger.example.test", role: "Relationship manager", group: "staff" },
  { email: "analyst@arranger.example.test", role: "Credit analyst", group: "staff" },
  { email: "officer@arranger.example.test", role: "Credit officer", group: "staff" },
  { email: "committee@arranger.example.test", role: "Credit committee member", group: "staff" },
  { email: "head@arranger.example.test", role: "Credit head", group: "staff" },
  { email: "structuring@arranger.example.test", role: "Structuring lead", group: "staff" },
  { email: "portfolio@arranger.example.test", role: "Portfolio analyst", group: "staff" },
  { email: "finance@arranger.example.test", role: "Finance (maker)", group: "staff" },
  { email: "finance2@arranger.example.test", role: "Finance (checker)", group: "staff" },
  { email: "risk@arranger.example.test", role: "Risk and compliance", group: "staff" },
  { email: "auditor@arranger.example.test", role: "Auditor", group: "staff" },
  { email: "support@arranger.example.test", role: "Support", group: "staff" },
  { email: "lender.admin@bank.example.test", role: "Lender admin (Demo Bank)", group: "lender" },
  { email: "lender.credit@bank.example.test", role: "Lender credit (Demo Bank)", group: "lender" },
  { email: "lender.admin@nbfc.example.test", role: "Lender admin (Demo NBFC)", group: "lender" },
  { email: "owner@castings.example.test", role: "Borrower admin (Precision Castings)", group: "borrower" },
  { email: "accounts@castings.example.test", role: "Borrower finance (Precision Castings)", group: "borrower" },
  { email: "owner@textiles.example.test", role: "Borrower admin (Shakti Textiles)", group: "borrower" },
  { email: "partner@ca.example.test", role: "Referral partner", group: "partner" },
  { email: "valuer@valuers.example.test", role: "Valuation agency", group: "agency" },
];

const PAGES: Record<Group, string[]> = {
  staff: [
    "/staff", "/tasks", "/staff/deals", "/staff/deals/:deal", "/staff/deals/:deal/data", "/staff/deals/:deal/underwriting",
    "/staff/deals/:deal/memo", "/staff/deals/:deal/room", "/staff/deals/:deal/closing", "/staff/deals/:deal/monitoring",
    "/staff/leads", "/staff/partners", "/staff/lenders", "/staff/finance", "/staff/compliance", "/staff/mis", "/staff/support",
    "/admin", "/admin/users", "/admin/orgs", "/admin/invitations", "/admin/approvals", "/admin/config", "/admin/audit",
    "/admin/health", "/admin/controls", "/admin/exceptions", "/admin/kris", "/admin/consents", "/security",
  ],
  lender: ["/lender", "/lender/onboarding", "/lender/profile", "/lender/deals", "/lender/deals/:deal", "/lender/portfolio", "/grievances", "/security", "/staff", "/admin"],
  borrower: ["/borrower", "/borrower/company", "/borrower/consents", "/borrower/documents", "/borrower/mandates", "/borrower/lenders", "/borrower/invoices", "/borrower/monitoring", "/tasks", "/grievances", "/security", "/staff", "/lender"],
  partner: ["/partner", "/grievances", "/security", "/staff", "/borrower"],
  agency: ["/agency", "/security", "/staff", "/borrower"],
};
// Screens a role must not reach; reaching one is a failure, being sent away is a pass.
const FORBIDDEN: Record<Group, string[]> = {
  staff: [],
  lender: ["/staff", "/admin"],
  borrower: ["/staff", "/lender"],
  partner: ["/staff", "/borrower"],
  agency: ["/staff", "/borrower"],
};

async function acceptTerms(c: Client) {
  const page = await c.req("/terms");
  const form = (page.text.match(/<form[^>]*>[\s\S]*?<\/form>/g) ?? []).find((f) => f.includes('name="version"'));
  if (!form) return false;
  const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const fd = new FormData();
  for (const m of form.matchAll(/<input[^>]*>/g)) {
    const name = m[0].match(/name="([^"]*)"/)?.[1];
    if (name) fd.append(unescape(name), unescape(m[0].match(/value="([^"]*)"/)?.[1] ?? ""));
  }
  const res = await fetch(BASE + "/terms", {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { origin: BASE, "x-forwarded-for": c.ip, cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join("; ") },
  });
  await res.text();
  return res.status >= 300 && res.status < 400 && !(res.headers.get("location") ?? "").includes("/terms");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function outcome(r: { status: number; location: string | null; text: string }) {
  if (r.status >= 300 && r.status < 400) return { kind: "redirect" as const, to: (r.location ?? "").replace(BASE, "") };
  const m = r.text.match(/NEXT_REDIRECT;[a-z]+;([^;"\\]+)/);
  if (m) return { kind: "redirect" as const, to: m[1]! };
  if (r.status === 404) return { kind: "missing" as const };
  if (r.status >= 500 || /Application error|Internal Server Error/i.test(r.text)) return { kind: "error" as const, status: r.status };
  return { kind: "ok" as const };
}

async function main() {
  console.log(`Live role check against ${BASE}, ${new Date().toISOString()}`);
  const health = await new Client("203.0.113.250").req("/api/health");
  console.log(`Health: ${health.status} ${health.text.slice(0, 60)}`);

  const report: string[] = [];
  let failures = 0;
  const toRemove: { client: Client; email: string }[] = [];
  let ip = 10;

  for (const a of ACCOUNTS) {
    // Sign-in allows 10 tries a minute from one address; keep well under it.
    await sleep(7000);
    const c = new Client(`203.0.113.${ip++}`);
    const lines: string[] = [];
    const s = await c.req("/api/auth/sign-in/email", { body: { email: a.email, password: PW } });
    if (s.status !== 200) {
      failures++;
      report.push(`FAIL ${a.role} (${a.email}): sign-in refused, HTTP ${s.status} ${s.text.slice(0, 100).replace(/\s+/g, " ")}`);
      continue;
    }
    const signIn = JSON.parse(s.text) as { twoFactorRedirect?: boolean };
    if (signIn.twoFactorRedirect) {
      report.push(`SKIP ${a.role} (${a.email}): already has an authenticator set up, so the run cannot sign in`);
      continue;
    }
    let mfa = "not needed";
    const home = await c.req("/");
    const first = outcome(home);
    const homeTo = first.kind === "redirect" ? first.to : "/";
    if (/sign-in\/verify/.test(homeTo)) {
      report.push(`SKIP ${a.role} (${a.email}): already has an authenticator set up, so the run cannot sign in`);
      continue;
    }
    if (/security\/setup/.test(homeTo) || /security\/setup/.test(home.text)) {
      const en = await c.req("/api/auth/two-factor/enable", { body: { password: PW } });
      const uri = en.status === 200 ? (JSON.parse(en.text).totpURI as string) : "";
      const secret = uri ? new URL(uri).searchParams.get("secret") : null;
      const v = secret ? await c.req("/api/auth/two-factor/verify-totp", { body: { code: totp(secret) } }) : { status: en.status, text: en.text };
      if (v.status === 200) {
        mfa = "set up for the run";
        toRemove.push({ client: c, email: a.email });
      } else {
        failures++;
        report.push(`FAIL ${a.role} (${a.email}): authenticator set-up refused, HTTP ${v.status}`);
        continue;
      }
    }
    let terms = "";
    let landed = outcome(await c.req("/"));
    if (landed.kind === "redirect" && landed.to.startsWith("/terms")) {
      // Test accounts accept the platform's own terms the way a person would: a plain form post.
      terms = (await acceptTerms(c)) ? "; accepted the platform terms" : "; could not accept the platform terms";
      landed = outcome(await c.req("/"));
    }
    lines.push(`lands on ${landed.kind === "redirect" ? landed.to : "/"}; authenticator ${mfa}${terms}`);

    let dealId: string | null = null;
    const listPath = a.group === "staff" ? "/staff/deals" : a.group === "lender" ? "/lender/deals" : null;
    if (listPath) {
      const list = await c.req(listPath);
      const m = list.text.match(new RegExp(`${listPath}/([0-9a-f]{8}-[0-9a-f-]{27})`));
      dealId = m?.[1] ?? null;
    }

    const bad: string[] = [];
    const sentAway: string[] = [];
    let opened = 0;
    let refused = 0;
    let slow = 0;
    for (const p of PAGES[a.group]) {
      if (p.includes(":deal") && !dealId) continue;
      const path = p.replace(":deal", dealId ?? "");
      const r = await c.req(path);
      const o = outcome(r);
      if (r.ms > 2000) slow++;
      const mustBeRefused = FORBIDDEN[a.group].includes(p);
      if (o.kind === "error") bad.push(`${p} server error ${o.status}`);
      else if (o.kind === "missing") {
        // The app answers "not found" for screens outside a role's permissions.
        refused++;
        if (!mustBeRefused) sentAway.push(p);
      }
      else if (mustBeRefused && o.kind === "ok") bad.push(`${p} opened but this role should be sent away`);
      else if (o.kind === "redirect" && /sign-in/.test(o.to)) bad.push(`${p} signed the user out`);
      else if (o.kind === "redirect" && /^\/terms/.test(o.to)) bad.push(`${p} still asks for the terms`);
      else if (o.kind === "redirect") {
        refused++;
        if (!mustBeRefused) sentAway.push(p);
      }
      else opened++;
    }
    lines.push(`${opened} screens opened, ${refused} closed to this role${slow ? `, ${slow} slower than 2 seconds` : ""}${dealId ? "" : ", no deal visible to open"}`);
    if (sentAway.length) lines.push(`closed: ${sentAway.join(" ")}`);
    if (bad.length) {
      failures++;
      report.push(`FAIL ${a.role} (${a.email}): ${lines.join("; ")}\n      ${bad.join("\n      ")}`);
    } else report.push(`PASS ${a.role} (${a.email}): ${lines.join("; ")}`);
  }

  // Remove the authenticators set up for this run, so each account is back as it was.
  let removed = 0;
  const notRemoved: string[] = [];
  for (const { client, email } of toRemove) {
    const d = await client.req("/api/auth/two-factor/disable", { body: { password: PW } });
    if (d.status === 200) removed++;
    else notRemoved.push(`${email} (HTTP ${d.status})`);
  }

  console.log("\n" + report.join("\n"));
  console.log(`\nAuthenticators set up for the run: ${toRemove.length}; removed again: ${removed}`);
  if (notRemoved.length) console.log(`Not removed (an admin can reset these under Admin, Users): ${notRemoved.join(", ")}`);
  const passed = report.filter((l) => l.startsWith("PASS")).length;
  console.log(`\nSummary: ${passed} passed, ${failures} failed, ${report.length - passed - failures} skipped, of ${ACCOUNTS.length} accounts`);
  if (failures || notRemoved.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
