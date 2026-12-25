import { expect, test } from "@playwright/test";
import { db, enrolTotp, enrolTotpOnPage, latestMail, signInPassword } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const EMAIL = "director@newforge.example.test";
const PASSWORD = "Steel-Mill-Pass-2026";

test("a borrower signs up, sets up a second factor, fills the profile and sends it for review", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page).toHaveURL(/\/register/);
  await page.getByLabel("Borrower").check();
  await page.getByLabel("Work email").fill(EMAIL);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText(/We sent a 6-digit code/)).toBeVisible();
  const code = (await latestMail(EMAIL)).match(/\b(\d{6})\b/)![1]!;
  await page.getByLabel("6-digit code from the email").fill(code);
  await page.getByLabel("Your full name").fill("Nisha Director");
  await page.getByLabel("Organisation name").fill("New Forge Industries (synthetic)");
  await page.getByLabel("Choose a password").fill(PASSWORD);
  await page.getByLabel("Repeat the password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create my account" }).click();

  await expect(page).toHaveURL(/\/welcome/, { timeout: 15_000 });
  await expect(page.getByText("1 of 5 steps done")).toBeVisible();
  // Nothing else is reachable before approval.
  await page.goto("/borrower");
  await expect(page).toHaveURL(/\/welcome/);

  await page.getByRole("link", { name: "Set it up" }).click();
  await expect(page).toHaveURL(/\/welcome\/security/);
  await enrolTotpOnPage(page, PASSWORD);
  await expect(page).toHaveURL(/\/welcome$/);

  await page.getByLabel("Organisation name").fill("New Forge Industries (synthetic)");
  await page.getByLabel("City").fill("Rajkot");
  await page.getByLabel("Sector").selectOption("Castings and forgings");
  await page.getByLabel("Yearly turnover").selectOption("₹5–25 crore");
  await page.getByLabel("Loan amount needed (₹)").fill("30000000");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Saved\. You can change these/)).toBeVisible();

  await page.getByRole("button", { name: "I have read and accept these terms" }).click();
  await expect(page.getByText("4 of 5 steps done")).toBeVisible();
  await page.getByRole("button", { name: "Send my profile for review" }).click();
  await expect(page.getByText(/someone on our team is checking it/)).toBeVisible();
});

test("a relationship manager sees it in Sign-ups and proposes approval for a second check", async ({ page }) => {
  const email = "rm@arranger.example.test";
  await db.query("delete from auth_session where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("delete from auth_two_factor where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("update auth_user set two_factor_enabled = false, locked_until = null, failed_sign_in_count = 0 where email = $1", [email]);
  await page.context().clearCookies();
  await signInPassword(page, email);
  await enrolTotp(page);
  await expect(page.getByText(/waiting for review/)).toBeVisible();
  await page.getByRole("link", { name: "Review sign-ups" }).click();
  await page.getByRole("link", { name: "New Forge Industries (synthetic)" }).click();
  await expect(page.getByText("Castings and forgings")).toBeVisible();
  await page.getByLabel("Why you are approving").fill("Spoke to the director; company details match");
  await page.getByRole("button", { name: "Approve and send for a second check" }).click();
  // The page re-renders with the new state in place of the forms.
  await expect(page.getByText(/Waiting for a second check under Admin, Approvals/)).toBeVisible();
});
