/**
 * Removes the authenticator from synthetic test accounts (emails ending .example.test) on a running
 * deployment, through the app's own "Reset second factor" admin action, as the second test admin.
 * Used to put test accounts back after a live role check could not remove what it set up.
 * The admin's own authenticator is set up for the run and removed again at the end.
 *
 *   BASE_URL=... SEED_PASSWORD=... RESET_EMAILS="a@x.example.test,b@y.example.test" tsx scripts/live-reset-test-mfa.ts
 */
import { BASE, Client as BaseClient, totp } from "./lib/http-client";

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
const ADMIN = "admin2@arranger.example.test";
const targets = (process.env.RESET_EMAILS ?? "").split(",").map((e) => e.trim()).filter(Boolean);
if (!PW) throw new Error("SEED_PASSWORD is not set");
if (!targets.length || targets.some((e) => !e.endsWith(".example.test") || e === ADMIN)) throw new Error("RESET_EMAILS must list synthetic test accounts only");

const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

async function postForm(c: Client, path: string, html: string, marker: string, fill: Record<string, string>) {
  const form = (html.match(/<form[^>]*>[\s\S]*?<\/form>/g) ?? []).find((f) => f.includes(marker));
  if (!form) return { status: 0, location: "form not found" };
  const fd = new FormData();
  for (const m of form.matchAll(/<input[^>]*>/g)) {
    const name = m[0].match(/name="([^"]*)"/)?.[1];
    if (!name) continue;
    const n = unescape(name);
    fd.append(n, n in fill ? fill[n]! : unescape(m[0].match(/value="([^"]*)"/)?.[1] ?? ""));
  }
  for (const [k, v] of Object.entries(fill)) if (!fd.has(k)) fd.append(k, v);
  const wait = lastAt + 800 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastAt = Date.now();
  const res = await fetch(BASE + path, {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { origin: BASE, "x-forwarded-for": c.ip, cookie: [...c.jar].map(([k, v]) => `${k}=${v}`).join("; ") },
  });
  const text = await res.text();
  return { status: res.status, location: res.headers.get("location") ?? text.slice(0, 200) };
}

async function main() {
  const c = new Client("203.0.113.200");
  const s = await c.req("/api/auth/sign-in/email", { body: { email: ADMIN, password: PW } });
  if (s.status !== 200) throw new Error(`Admin sign-in refused: HTTP ${s.status}`);
  if (JSON.parse(s.text).twoFactorRedirect) throw new Error("The second test admin already has an authenticator; reset it by hand first");
  const en = await c.req("/api/auth/two-factor/enable", { body: { password: PW } });
  const secret = new URL(JSON.parse(en.text).totpURI as string).searchParams.get("secret")!;
  const v = await c.req("/api/auth/two-factor/verify-totp", { body: { code: totp(secret) } });
  if (v.status !== 200) throw new Error(`Admin authenticator set-up refused: HTTP ${v.status}`);
  const terms = await c.req("/terms");
  if (terms.status === 200 && terms.text.includes('name="version"')) await postForm(c, "/terms", terms.text, 'name="version"', {});

  const results: string[] = [];
  for (const email of targets) {
    const list = await c.req(`/admin/users?q=${encodeURIComponent(email)}`);
    const id = list.text.match(/\/admin\/users\/([0-9a-f]{8}-[0-9a-f-]{27})/)?.[1];
    if (!id) {
      results.push(`${email}: not found in Admin, Users`);
      continue;
    }
    const page = await c.req(`/admin/users/${id}`);
    const r = await postForm(c, `/admin/users/${id}`, page.text, 'name="identityCheck"', {
      userId: id,
      identityCheck: "Synthetic test account: authenticator set up by the automated live role check, removed again",
    });
    // Proof: the account signs in again without asking for an authenticator code.
    const probe = await new Client("203.0.113.201").req("/api/auth/sign-in/email", { body: { email, password: PW } });
    const cleared = probe.status === 200 && !JSON.parse(probe.text).twoFactorRedirect;
    results.push(`${email}: ${cleared ? "authenticator removed" : `still asks for an authenticator (reset answered HTTP ${r.status}, ${String(r.location).slice(0, 80)})`}`);
  }

  const d = await c.req("/api/auth/two-factor/disable", { body: { password: PW } });
  console.log(results.join("\n"));
  console.log(`Second test admin's own authenticator removed: ${d.status === 200 ? "yes" : `no (HTTP ${d.status})`}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
