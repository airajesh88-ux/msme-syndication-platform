import { expect, test, type Page } from "@playwright/test";
import { ageSession, db, enrolTotp, freshTotp, latestMail, PW, signInPassword, verifyTotp } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);
const secrets: Record<string, string> = {};
const assignForm = (page: Page) => page.locator("form").filter({ has: page.getByRole("button", { name: "Assign role" }) });

test("staff: password, forced authenticator enrolment, then code at every sign-in", async ({ page }) => {
  await signInPassword(page, "admin@arranger.example.test");
  secrets.admin = await enrolTotp(page);
  await expect(page).toHaveURL(/\/staff/);
  await page.getByRole("button", { name: "Sign out" }).click();
  // The button signs out in the browser and then moves to the sign-in page; wait for that, so the
  // next page load does not race the sign-out request and land back on the signed-in workspace.
  await expect(page.getByLabel("Email")).toBeVisible({ timeout: 15_000 });
  await signInPassword(page, "admin@arranger.example.test");
  await expect(page).toHaveURL(/\/sign-in\/two-factor/);
  await verifyTotp(page, secrets.admin!);
  await expect(page).toHaveURL(/\/staff/);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Admin and controls console" })).toBeVisible();
});

test("lockout after five wrong passwords", async ({ page }) => {
  for (let i = 0; i < 5; i++) {
    await signInPassword(page, "portfolio@arranger.example.test", "wrong-password-xyz");
    // Wait for each refusal, so the next attempt does not cancel the previous request.
    await expect(page.locator('[role="alert"]').filter({ hasText: /invalid|not right|locked/i }).first()).toBeVisible();
  }
  // The right password is refused too while the account is locked, with the same answer as a wrong one.
  await signInPassword(page, "portfolio@arranger.example.test", PW);
  await expect(page.getByRole("alert").filter({ hasText: /not right/i })).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in$/);
  const { rows } = await db.query("select locked_until > now() as locked from auth_user where email = 'portfolio@arranger.example.test'");
  expect(rows[0].locked).toBe(true);
  await db.query("update auth_user set locked_until = null, failed_sign_in_count = 0 where email = 'portfolio@arranger.example.test'");
});

test("idle session expiry signs the user out", async ({ page }) => {
  await signInPassword(page, "admin@arranger.example.test");
  await verifyTotp(page, secrets.admin!);
  await expect(page).toHaveURL(/\/staff/);
  await ageSession("admin@arranger.example.test", "updated_at", 16);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/sign-in\?reason=idle/);
});

test("step-up is required for a role change after 10 minutes", async ({ page }) => {
  await signInPassword(page, "admin@arranger.example.test");
  await verifyTotp(page, secrets.admin!);
  await expect(page).toHaveURL(/\/staff/);
  await ageSession("admin@arranger.example.test", "mfa_verified_at", 11);
  const u = await db.query("select id from auth_user where email = 'rm@arranger.example.test'");
  await page.goto(`/admin/users/${u.rows[0].id}`);
  let form = assignForm(page);
  await form.locator('select[name="orgId"]').selectOption({ label: "Arranger Platform (demo)" });
  await form.locator('select[name="roleKey"]').selectOption("support");
  await form.locator('input[name="reason"]').fill("Needs read-only help desk access");
  await form.getByRole("button", { name: "Assign role" }).click();
  await page.getByRole("link", { name: "Confirm with your second factor" }).click();
  await expect(page).toHaveURL(/\/step-up/);
  await page.getByLabel("Authenticator code").fill(await freshTotp(secrets.admin!));
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page).toHaveURL(/\/admin\/users\//);
  form = assignForm(page);
  await form.locator('select[name="orgId"]').selectOption({ label: "Arranger Platform (demo)" });
  await form.locator('select[name="roleKey"]').selectOption("support");
  await form.locator('input[name="reason"]').fill("Needs read-only help desk access");
  await form.getByRole("button", { name: "Assign role" }).click();
  await expect(page.getByText("Role assigned")).toBeVisible();
});

test("lender invitation: accept, set password, enrol second factor", async ({ page }) => {
  await signInPassword(page, "admin@arranger.example.test");
  await verifyTotp(page, secrets.admin!);
  await page.goto("/admin/users");
  const invite = page.locator("form").filter({ has: page.getByRole("button", { name: "Send invitation" }) });
  await invite.locator('input[name="name"]').fill("E2E Lender Viewer");
  await invite.locator('input[name="email"]').fill("e2e.viewer@bank.example.test");
  await invite.locator('select[name="orgId"]').selectOption({ label: "Demo Bank Ltd (synthetic) (lender)" });
  await invite.locator('select[name="roleKey"]').selectOption("lender_viewer");
  await invite.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Invitation sent")).toBeVisible();
  const token = (await latestMail("e2e.viewer@bank.example.test")).match(/\/invite\/([A-Za-z0-9_-]+)/)![1];
  await page.context().clearCookies();
  await page.goto(`/invite/${token}`);
  await page.getByLabel("Choose a password").fill("E2E-Lender-Pass-2026");
  await page.getByLabel("Repeat the password").fill("E2E-Lender-Pass-2026");
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await enrolTotp(page, "E2E-Lender-Pass-2026");
  // A new person reads and accepts the platform terms once, after the second factor.
  await expect(page).toHaveURL(/\/terms/);
  await expect(page.getByTestId("terms-body")).toContainText("synthetic data only");
  await page.getByRole("button", { name: "I have read and accept these terms" }).click();
  await expect(page).toHaveURL(/\/lender/);
  const accepted = await db.query("select terms_version from auth_user where email = 'e2e.viewer@bank.example.test'");
  expect(accepted.rows[0].terms_version).toBeTruthy();
  // Lenders cannot open the admin console.
  const res = await page.goto("/admin");
  expect(res?.status()).toBe(404);
  // The link is single use.
  await page.goto(`/invite/${token}`);
  await expect(page.getByText(/already been used/)).toBeVisible();
});

test("borrower user signs in with an emailed one-time code", async ({ page }) => {
  await page.goto("/sign-in/code");
  await page.getByLabel("Email").fill("accounts@castings.example.test");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText(/a code is on its way/)).toBeVisible();
  const code = (await latestMail("accounts@castings.example.test")).match(/\b(\d{6})\b/)![1]!;
  await page.getByLabel("Code").fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/borrower/);
});

test("maker and checker: a privileged role needs a second admin", async ({ browser }) => {
  test.setTimeout(240_000);
  const maker = await (await browser.newContext()).newPage();
  await signInPassword(maker, "admin@arranger.example.test");
  await verifyTotp(maker, secrets.admin!);
  const u = await db.query("select id from auth_user where email = 'analyst@arranger.example.test'");
  await maker.goto(`/admin/users/${u.rows[0].id}`);
  const mform = assignForm(maker);
  await mform.locator('select[name="orgId"]').selectOption({ label: "Arranger Platform (demo)" });
  await mform.locator('select[name="roleKey"]').selectOption("credit_officer");
  await mform.locator('input[name="limitRupees"]').fill("5000000");
  await mform.locator('input[name="reason"]').fill("Promoted to credit officer");
  await mform.getByRole("button", { name: "Assign role" }).click();
  await expect(maker.getByText(/waiting for a second person/)).toBeVisible();
  await maker.goto("/admin/approvals");
  await expect(maker.getByRole("button", { name: "Cancel my request" })).toBeVisible();
  await expect(maker.getByRole("button", { name: "Approve" })).toHaveCount(0);

  const checker = await (await browser.newContext()).newPage();
  await signInPassword(checker, "admin2@arranger.example.test");
  const secret2 = await enrolTotp(checker);
  await checker.goto("/admin/approvals");
  await checker.getByPlaceholder("Checker comment").first().fill("HR letter checked");
  await checker.getByRole("button", { name: "Approve" }).first().click();
  // The request leaves the waiting list once applied, so check the decided table.
  await expect(checker.getByRole("cell", { name: "approved", exact: true })).toBeVisible();
  expect(secret2).toBeTruthy();
});
