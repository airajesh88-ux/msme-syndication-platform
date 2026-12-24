import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M4: a partner's referral becomes a mandated deal, all in the browser. */
test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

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

const company = `E2E Referral ${Date.now()} (synthetic)`;
let dealUrl = "";
let dealCode = "";

test("the partner accepts its agreement, refers a business and sees only its own referrals", async ({ page }) => {
  await db.query("delete from auth_session where user_id = (select id from auth_user where email = $1)", ["partner@ca.example.test"]);
  await page.context().clearCookies();
  await signInPassword(page, "partner@ca.example.test");
  await page.waitForURL(/\/partner/);
  const accept = page.getByRole("button", { name: "Accept agreement" });
  if (await accept.isVisible()) {
    await page.getByLabel("Your full name").fill("Pooja Partner");
    await page.getByLabel(/I am authorised to accept this agreement/).check();
    await accept.click();
    await expect(page.getByRole("heading", { name: "Refer a business" })).toBeVisible({ timeout: 15_000 });
  }
  await page.locator('input[name="companyName"]').fill(company);
  await page.locator('input[name="contactName"]').fill("Ravi Kumar");
  await page.locator('select[name="sector"]').selectOption("Castings and forgings");
  await page.locator('select[name="turnoverBand"]').selectOption({ index: 2 });
  await page.locator('input[name="requestedAmountRupees"]').fill("30000000");
  await page.getByLabel(/agreed that the arranger may contact it/).check();
  await page.getByRole("button", { name: "Send referral" }).click();
  await ok(page, "The referral is with our team");
  await expect(page.getByRole("row").filter({ hasText: company }).getByText("Received")).toBeVisible();
  // Leads the partner did not refer are not listed.
  await expect(page.getByRole("row").filter({ hasText: "Sunrise Auto Components" })).toHaveCount(0);
  expect((await page.goto("/staff/leads"))?.status()).toBe(404);
});

test("the RM takes the lead, qualifies it against the checklist and converts it into a deal", async ({ page }) => {
  await signInFresh(page, "rm@arranger.example.test");
  await page.goto("/staff/leads");
  await page.getByRole("row").filter({ hasText: company }).getByRole("link").click();
  await page.getByRole("button", { name: "Take this lead" }).click();
  await expect(page.getByRole("button", { name: "Check against policy" })).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("What happened").fill("Called the promoter; keen to proceed");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByText("Called the promoter; keen to proceed")).toBeVisible({ timeout: 15_000 });
  for (const key of ["manufacturing", "vintage", "turnover", "gst_filing", "no_default", "profitable", "audited"]) {
    await page.locator(`input[name="q_${key}"][value="yes"]`).check();
  }
  await page.getByRole("button", { name: "Check against policy" }).click();
  await expect(page.getByRole("heading", { name: "Convert to a deal" })).toBeVisible({ timeout: 15_000 });
  await page.locator('input[name="dealName"]').fill("Press line (E2E)");
  await page.locator('select[name="borrowerOrgId"]').selectOption({ label: "Precision Castings Pvt Ltd (synthetic)" });
  await page.getByRole("button", { name: "Create the deal" }).click();
  await page.waitForURL(/\/staff\/deals\//);
  dealUrl = page.url();
  dealCode = (await page.getByRole("heading", { level: 1 }).innerText()).split(" · ")[0]!.trim();
  await expect(page.getByText("Qualified", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Send mandate letter" }).click();
  await expect(page.getByText("waiting for the borrower")).toBeVisible({ timeout: 15_000 });
});

test("the borrower's admin signs the mandate letter and does its profile task; the RM moves the deal to Mandated", async ({ page }) => {
  await signInFresh(page, "owner@castings.example.test");
  await page.goto("/borrower/mandates");
  const card = page.locator("section").filter({ hasText: "Press line (E2E)" }).filter({ hasText: "waiting for your signature" });
  await card.getByLabel("Your full name").fill("Bala Borrower");
  await card.getByLabel(/I am authorised to sign for the company/).check();
  await card.getByRole("button", { name: "Sign the letter" }).click();
  await expect(page.locator("section").filter({ hasText: "Press line (E2E)" }).getByText("Signed by Bala Borrower")).toBeVisible({ timeout: 15_000 });
  await page.goto("/tasks");
  const task = page.getByTestId("task").filter({ hasText: dealCode }).filter({ hasText: "Share your company profile" });
  await task.getByLabel("What was done").fill("Profile shared");
  await task.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByText("Recently done by you")).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "rm@arranger.example.test");
  await page.goto(dealUrl);
  await page.getByRole("button", { name: "Move to Mandated" }).click();
  await expect(page.getByRole("button", { name: "Move to Borrower onboarding" })).toBeVisible({ timeout: 15_000 });
});

test("onboarding: the borrower uploads a checklist document, the analyst accepts it, and the deal waits for the rest", async ({ page }) => {
  await signInFresh(page, "rm@arranger.example.test");
  await page.goto("/tasks");
  const pack = page.getByTestId("task").filter({ hasText: dealCode }).filter({ hasText: "onboarding pack" });
  await pack.getByLabel("What was done").fill("Pack sent");
  await pack.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByTestId("task").filter({ hasText: dealCode }).filter({ hasText: "onboarding pack" })).toHaveCount(0, { timeout: 15_000 });
  await page.goto(dealUrl);
  await page.getByRole("button", { name: "Move to Borrower onboarding" }).click();
  await expect(page.getByRole("heading", { name: "Borrower onboarding" })).toBeVisible({ timeout: 15_000 });

  await db.query("delete from auth_session where user_id = (select id from auth_user where email = $1)", ["accounts@castings.example.test"]);
  await page.context().clearCookies();
  await signInPassword(page, "accounts@castings.example.test");
  await page.waitForURL(/\/borrower/);
  await page.goto("/borrower/documents");
  await page.getByRole("link", { name: new RegExp(dealCode) }).first().click().catch(() => undefined);
  const item = page.getByTestId("item-audited_financials");
  await item.locator('input[type="file"]').setInputFiles({ name: "audited-fy24.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% E2E synthetic accounts\n%%EOF\n") });
  await item.locator("button", { hasText: "Upload" }).click();
  await expect(page.getByTestId("item-audited_financials").getByText("waiting for review")).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "analyst@arranger.example.test");
  await page.goto(dealUrl);
  const row = page.locator("li").filter({ hasText: "Audited financial statements" }).filter({ has: page.getByRole("button", { name: "Accept" }) });
  await row.getByRole("button", { name: "Accept" }).click();
  await expect(page.locator("li").filter({ hasText: "Audited financial statements" }).getByText("accepted").first()).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "rm@arranger.example.test");
  await page.goto(dealUrl);
  await page.getByRole("button", { name: "Move to Analysis" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Onboarding is not finished" })).toBeVisible({ timeout: 15_000 });
});

test("data layer: the analyst pulls data for an onboarded deal and sees each figure's source and the cross-checks", async ({ page }) => {
  await signInFresh(page, "analyst@arranger.example.test");
  await page.goto("/staff/deals");
  await page.getByRole("link", { name: /DL-1001/ }).first().click();
  await page.getByRole("link", { name: "Data and cross-checks" }).click();
  await page.getByRole("button", { name: "Run all pulls" }).click();
  await expect(page.getByTestId("figure-gst.monthly_turnover")).toContainText("GST network", { timeout: 20_000 });
  await expect(page.getByTestId("figure-litigation.cases")).toContainText("Litigation search");
  await page.getByRole("button", { name: "Read uploaded bank statement" }).click();
  await expect(page.getByTestId("figure-bank.monthly").filter({ hasText: "Uploaded bank statement" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Run cross-checks" }).click();
  await expect(page.getByRole("row").filter({ hasText: "GST sales and bank credits" }).getByText("Agree", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("row").filter({ hasText: "Account Aggregator data and the uploaded statement" }).getByText("Agree", { exact: true })).toBeVisible();
});
