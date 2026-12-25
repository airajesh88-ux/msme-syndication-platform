import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import pg from "pg";

export const PW = process.env.SEED_PASSWORD ?? "Synthetic-Pass-2026!";
export const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

function b32(s: string) {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s) bits += a.indexOf(ch).toString(2).padStart(5, "0");
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totp(secret: string, at = Date.now()) {
  const c = Buffer.alloc(8);
  c.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac("sha1", b32(secret)).update(c).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

export async function signInPassword(page: Page, email: string, password = PW) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Completes forced enrolment and returns the TOTP secret. */
export async function enrolTotp(page: Page, password = PW) {
  await expect(page).toHaveURL(/\/security\/setup/);
  const secret = await enrolTotpOnPage(page, password);
  // Wait for the app's own redirect so a following goto() does not race it.
  await page.waitForURL((u) => !u.pathname.startsWith("/security/setup"), { timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  return secret;
}

/** Works the authenticator-app path of the set-up screen wherever it appears. */
export async function enrolTotpOnPage(page: Page, password = PW) {
  await page.getByRole("button", { name: "Use an authenticator app" }).click();
  await page.getByLabel("Your password").fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
  // The key sits behind "Can't scan?"; it is in the page either way.
  const secret = (await page.getByTestId("totp-secret").textContent())!.trim();
  await page.getByLabel("Then type the 6-digit code the app shows").fill(await freshTotp(secret));
  await page.getByRole("button", { name: "Check the code" }).click();
  await expect(page.getByTestId("backup-codes")).toBeVisible();
  await page.getByLabel("I have saved my backup codes").check();
  await page.getByRole("button", { name: "Finish" }).click();
  return secret;
}

export async function latestMail(to: string) {
  const r = await db.query("select body from dev_outbox where recipient = $1 order by created_at desc limit 1", [to]);
  return (r.rows[0]?.body as string) ?? "";
}

export async function ageSession(email: string, column: "updated_at" | "created_at" | "mfa_verified_at", minutes: number) {
  await db.query(`update auth_session set ${column} = now() - ($2 || ' minutes')::interval where user_id = (select id from auth_user where email = $1)`, [email, String(minutes)]);
}

const lastUsed = new Map<string, number>();
/** Authenticator codes are single use, so wait for a new 30-second window when needed. */
export async function freshTotp(secret: string) {
  let step = Math.floor(Date.now() / 30000);
  if (lastUsed.get(secret) === step) {
    await new Promise((r) => setTimeout(r, 30000 - (Date.now() % 30000) + 500));
    step = Math.floor(Date.now() / 30000);
  }
  lastUsed.set(secret, step);
  return totp(secret);
}

/** Second step of sign-in; fails with the page's message if the code is refused. */
export async function verifyTotp(page: Page, secret: string) {
  await expect(page).toHaveURL(/\/sign-in\/two-factor/);
  await page.getByLabel("Authenticator code").fill(await freshTotp(secret));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 15_000 }).catch(async () => {
    const msg = await page.locator('[role="alert"]').allTextContents();
    throw new Error(`Second-factor sign-in did not complete: ${msg.join(" | ")}`);
  });
}
