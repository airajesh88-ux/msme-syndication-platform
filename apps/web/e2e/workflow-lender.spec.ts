import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M6: a lender signs its agreement, proposes a profile change, and the arranger's checker approves it. */
test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

const ok = (page: Page, text: string | RegExp) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible({ timeout: 15_000 });

async function signInFresh(page: Page, email: string) {
  await db.query("delete from auth_session where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("delete from auth_two_factor where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("update auth_user set two_factor_enabled = false, locked_until = null, failed_sign_in_count = 0 where email = $1", [email]);
  await page.context().clearCookies();
  await signInPassword(page, email);
  return enrolTotp(page);
}

test("the NBFC's signatory signs the agreement and the portal shows the lender as active", async ({ page }) => {
  await signInFresh(page, "lender.admin@nbfc.example.test");
  await page.goto("/lender/onboarding");
  await expect(page.getByText("LENDER FEE AND NON-CIRCUMVENTION AGREEMENT")).toBeVisible();
  await page.getByLabel("Your full name").fill("Neha NBFC");
  await page.getByLabel(/I am an authorised signatory/).check();
  await page.getByRole("button", { name: "Sign agreement" }).click();
  await expect(page.getByText(/Signed by Neha NBFC/)).toBeVisible({ timeout: 15_000 });
  await page.goto("/lender");
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
});

test("the bank proposes a tighter profile; it waits for the checker; the structuring lead approves it", async ({ page }) => {
  await signInFresh(page, "lender.admin@bank.example.test");
  await page.goto("/lender/profile");
  await expect(page.getByRole("heading", { name: /Current profile: version/ })).toBeVisible();
  await page.locator('input[name="minDscr"]').fill("1.5");
  await page.locator('input[name="changeNote"]').fill("Board raised the cover floor");
  await page.getByRole("button", { name: "Send for approval" }).click();
  await ok(page, "Sent for approval");
  await expect(page.getByRole("heading", { name: /waiting for the arranger's approval/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("row").filter({ hasText: "Minimum debt service cover" }).getByText("1.5")).toBeVisible();

  await signInFresh(page, "structuring@arranger.example.test");
  await page.goto("/staff/lenders");
  await page.getByRole("link", { name: "Demo Bank Ltd (synthetic)" }).click();
  await expect(page.getByRole("heading", { name: /to check/ })).toBeVisible();
  await page.getByLabel("Approval comment").fill("Matches the board note");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading", { name: /to check/ })).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText("1.5x")).toBeVisible();
});

test("a lender cannot open staff lender screens, and staff cannot open the lender portal", async ({ page }) => {
  await signInFresh(page, "lender.credit@bank.example.test");
  expect((await page.goto("/staff/lenders"))?.status()).toBe(404);
  await page.goto("/lender/profile");
  await expect(page.getByRole("button", { name: "Send for approval" })).toHaveCount(0);
  await signInFresh(page, "rm@arranger.example.test");
  expect((await page.goto("/lender/profile"))?.status()).toBe(404);
});
