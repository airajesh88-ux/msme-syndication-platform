import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/**
 * Every admin control, used in a real browser by a role that may use it, and checked to be
 * absent for roles that may not. Runs after sign-in.spec.ts, so it resets second factors first.
 */
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const form = (page: Page, button: string) => page.locator("form").filter({ has: page.getByRole("button", { name: button, exact: true }) });
const ok = (page: Page, text: string | RegExp) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible({ timeout: 15_000 });

/** Signs in as a staff or lender user with a fresh authenticator enrolment. */
async function signInFresh(page: Page, email: string) {
  await db.query("delete from auth_session where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("delete from auth_two_factor where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("update auth_user set two_factor_enabled = false, locked_until = null, failed_sign_in_count = 0 where email = $1", [email]);
  await page.context().clearCookies();
  await signInPassword(page, email);
  return enrolTotp(page);
}

test("organisations: create, suspend and reactivate", async ({ page }) => {
  await signInFresh(page, "admin@arranger.example.test");
  await page.goto("/admin/orgs");
  const name = `E2E Lender ${Date.now()} (synthetic)`;
  const create = form(page, "Create");
  await create.getByLabel("Name").fill(name);
  await create.getByLabel("Type").selectOption("lender");
  await create.getByRole("button", { name: "Create" }).click();
  await ok(page, "Organisation created");
  const row = page.getByRole("row").filter({ hasText: name });
  await row.getByPlaceholder("Reason").fill("End-to-end test");
  await row.getByRole("button", { name: "Suspend" }).click();
  await expect(page.getByRole("row").filter({ hasText: name }).getByText("Suspended")).toBeVisible();
  const again = page.getByRole("row").filter({ hasText: name });
  await again.getByPlaceholder("Reason").fill("Test finished");
  await again.getByRole("button", { name: "Reactivate" }).click();
  await expect(page.getByRole("row").filter({ hasText: name }).getByText("Active")).toBeVisible();
});

test("invitations: send, see in the list, withdraw", async ({ page }) => {
  await signInFresh(page, "admin@arranger.example.test");
  await page.goto("/admin/invitations");
  const f = form(page, "Send invitation");
  const email = `e2e.${Date.now()}@textiles.example.test`;
  await f.getByLabel("Name").fill("E2E Invitee");
  await f.getByLabel("Email").fill(email);
  await f.getByLabel("Organisation").selectOption({ label: "Shakti Textiles (synthetic) (borrower)" });
  await f.locator("select[name=\"roleKey\"]").selectOption("borrower_finance");
  await f.getByRole("button", { name: "Send invitation" }).click();
  await ok(page, "Invitation sent");
  await page.goto("/admin/outbox");
  await expect(page.getByRole("row").filter({ hasText: email })).toBeVisible();
  await page.goto("/admin/invitations");
  const row = page.getByRole("row").filter({ hasText: email });
  await expect(row.getByText("Open")).toBeVisible();
  await row.getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByRole("row").filter({ hasText: email }).getByText("Withdrawn")).toBeVisible();
});

test("feature flags, IP allowlist and jobs", async ({ page }) => {
  await signInFresh(page, "admin@arranger.example.test");
  await page.goto("/admin/flags");
  const flagForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Save" }) }).first();
  await flagForm.locator('select[name="enabled"]').selectOption("false");
  await flagForm.getByRole("button", { name: "Save" }).click();
  await ok(page, "Flag updated");

  await page.goto("/admin/security");
  const add = form(page, "Add range");
  await add.getByPlaceholder("203.0.113.0/24").fill("10.20.0.0/16");
  await add.getByPlaceholder("Office network").fill("E2E test range");
  await add.getByRole("button", { name: "Add range" }).click();
  await ok(page, "Allowlist entry added");
  await page.reload();
  await page.locator("li").filter({ hasText: "10.20.0.0/16" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.locator("li").filter({ hasText: "10.20.0.0/16" })).toHaveCount(0, { timeout: 15_000 });

  await page.goto("/admin/health");
  await form(page, "Run now").first().getByRole("button", { name: "Run now" }).click();
  await ok(page, "Job finished");
});

test("user controls: deactivate, reactivate, sign out everywhere, reset second factor", async ({ page }) => {
  await signInFresh(page, "admin@arranger.example.test");
  const { rows } = await db.query("select id from auth_user where email = 'partner@ca.example.test'");
  await page.goto(`/admin/users/${rows[0].id}`);
  const status = form(page, "Deactivate user");
  await status.getByLabel("Reason").fill("End-to-end test");
  await status.getByRole("button", { name: "Deactivate user" }).click();
  await ok(page, "User deactivated");
  await page.reload();
  const back = form(page, "Reactivate user");
  await back.getByLabel("Reason").fill("Test finished");
  await back.getByRole("button", { name: "Reactivate user" }).click();
  await ok(page, "User reactivated");
  await form(page, "Sign out of every session").getByRole("button").click();
  await ok(page, "Signed out of every session");
  page.once("dialog", (d) => d.accept());
  const mfa = form(page, "Reset second factor");
  await mfa.getByLabel("How you confirmed their identity").fill("Video call with photo ID (test)");
  await mfa.getByRole("button", { name: "Reset second factor" }).click();
  await ok(page, "Second factor reset");
});

test("role matrix change is proposed by an admin and rejected by risk", async ({ browser }) => {
  const a = await (await browser.newContext()).newPage();
  await signInFresh(a, "admin@arranger.example.test");
  await a.goto("/admin/roles");
  const f = form(a, "Propose change");
  await f.locator("select[name=\"roleKey\"]").selectOption({ label: "Relationship manager" });
  await f.getByLabel("Reason").fill("E2E: try adding report preparation");
  await f.getByLabel(/Add permissions/).selectOption(["report.prepare"]);
  await f.getByRole("button", { name: "Propose change" }).click();
  await ok(a, "Change proposed");

  const r = await (await browser.newContext()).newPage();
  await signInFresh(r, "risk@arranger.example.test");
  await r.goto("/admin/approvals");
  const card = r.getByTestId("change-request").filter({ hasText: "E2E: try adding report preparation" });
  await card.getByPlaceholder("Why rejected").fill("Not needed for the test");
  await card.getByRole("button", { name: "Reject" }).click();
  await expect(r.getByRole("row").filter({ hasText: "Not needed for the test" }).getByText("rejected", { exact: true })).toBeVisible({ timeout: 15_000 });
});

test("credit policy: credit head proposes, risk approves", async ({ browser }) => {
  const h = await (await browser.newContext()).newPage();
  await signInFresh(h, "head@arranger.example.test");
  await h.goto("/admin");
  await expect(h).toHaveURL(/\/admin\/approvals/);
  await expect(h.getByRole("link", { name: "Users" })).toHaveCount(0);
  await h.goto("/admin/config");
  await h.getByText("Propose a new version").first().click();
  const f = form(h, "Propose version").first();
  await f.getByLabel("Reason").fill("E2E: re-propose current limits");
  await f.getByRole("button", { name: "Propose version" }).click();
  await ok(h, "New version proposed");

  const r = await (await browser.newContext()).newPage();
  await signInFresh(r, "risk@arranger.example.test");
  await r.goto("/admin/approvals");
  const card = r.getByTestId("change-request").filter({ hasText: "E2E: re-propose current limits" });
  await card.getByPlaceholder("Checker comment").fill("Approved in test");
  await card.getByRole("button", { name: "Approve" }).click();
  // The request leaves the waiting list and shows as approved under Decided.
  await expect(r.getByRole("row").filter({ hasText: "Approved in test" }).getByText("approved", { exact: true })).toBeVisible({ timeout: 15_000 });
});

test("auditor: reads everything, verifies the chain, sees no change controls", async ({ page }) => {
  await signInFresh(page, "auditor@arranger.example.test");
  await page.goto("/admin/audit");
  await form(page, "Verify hash chain now").getByRole("button").click();
  await ok(page, "Hash chain intact");
  await page.getByLabel("Action starts with").fill("auth.sign_in");
  await page.getByLabel("Action starts with").press("Enter");
  await expect(page.getByRole("cell", { name: /auth\.sign_in/ }).first()).toBeVisible();
  for (const [path, absent] of [
    ["/admin/flags", "Save"],
    ["/admin/health", "Run now"],
    ["/admin/security", "Add range"],
    ["/admin/roles", "Propose change"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: absent })).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: "Invitations" })).toHaveCount(0);
  const { rows } = await db.query("select id from auth_user where email = 'partner@ca.example.test'");
  await page.goto(`/admin/users/${rows[0].id}`);
  await expect(page.getByRole("button", { name: "Assign role" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Deactivate user" })).toHaveCount(0);
});

test("relationship manager invites a borrower user; lender admin invites into own bank only", async ({ browser }) => {
  const rm = await (await browser.newContext()).newPage();
  await signInFresh(rm, "rm@arranger.example.test");
  // sign-in.spec.ts also gives this user the support role, so open Invitations directly.
  await rm.goto("/admin/invitations");
  const f = form(rm, "Send invitation");
  await expect(f.getByLabel("Organisation").locator("option", { hasText: "(lender)" })).toHaveCount(0);
  await f.getByLabel("Name").fill("RM Invitee");
  await f.getByLabel("Email").fill(`rm.${Date.now()}@castings.example.test`);
  await f.getByLabel("Organisation").selectOption({ label: "Precision Castings Pvt Ltd (synthetic) (borrower)" });
  await f.locator("select[name=\"roleKey\"]").selectOption("borrower_finance");
  await f.getByRole("button", { name: "Send invitation" }).click();
  await ok(rm, "Invitation sent");

  const la = await (await browser.newContext()).newPage();
  await signInFresh(la, "lender.admin@nbfc.example.test");
  await la.getByRole("link", { name: "Team" }).click();
  await expect(la).toHaveURL(/\/admin\/invitations/);
  const g = form(la, "Send invitation");
  await expect(g.getByLabel("Organisation").locator("option")).toHaveCount(1);
  await g.getByLabel("Name").fill("NBFC Credit");
  await g.getByLabel("Email").fill(`credit.${Date.now()}@nbfc.example.test`);
  await g.locator("select[name=\"roleKey\"]").selectOption("lender_credit");
  await g.getByRole("button", { name: "Send invitation" }).click();
  await ok(la, "Invitation sent");
});

test("own security page: sessions listed and another session revoked", async ({ browser }) => {
  // Two sessions for the same user: one is signed in here, the other is added directly.
  const page = await (await browser.newContext()).newPage();
  await signInFresh(page, "structuring@arranger.example.test");
  await db.query(
    `insert into auth_session (id, user_id, token, expires_at, created_at, updated_at, ip_address, user_agent)
     select gen_random_uuid(), id, 'e2e-other-' || gen_random_uuid(), now() + interval '1 hour', now(), now(), '198.51.100.99', 'Other laptop'
     from auth_user where email = 'structuring@arranger.example.test'`,
  );
  await page.goto("/security");
  await expect(page.getByRole("heading", { name: "Your account security" })).toBeVisible();
  const other = page.getByRole("row").filter({ hasText: "Other laptop" });
  await other.getByRole("button", { name: "Sign out" }).click();
  // The signed-out session leaves the list; this device stays signed in.
  await expect(page.getByRole("row").filter({ hasText: "Other laptop" })).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText("This device")).toBeVisible();
});
