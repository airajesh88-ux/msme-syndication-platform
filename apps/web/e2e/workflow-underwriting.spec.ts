import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M8: spreading, scorecards, collateral, gap analysis and agency work on the sample deal at analysis. */
test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

async function signInFresh(page: Page, email: string) {
  await db.query("delete from auth_session where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("delete from auth_two_factor where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("update auth_user set two_factor_enabled = false, locked_until = null, failed_sign_in_count = 0 where email = $1", [email]);
  await page.context().clearCookies();
  await signInPassword(page, email);
  return enrolTotp(page);
}

let uwUrl = "";
const CSV = [
  "Line,FY2025,FY2024",
  "revenue,1000000000,800000000",
  "cogs,600000000,500000000",
  "employee_costs,100000000,90000000",
  "other_opex,100000000,80000000",
  "depreciation,30000000,28000000",
  "interest,40000000,38000000",
  "pat,95000000,40000000",
  "inventory,150000000,120000000",
  "receivables,200000000,170000000",
  "cash,50000000,40000000",
  "equity,400000000,320000000",
  "long_term_debt,300000000,250000000",
  "current_maturities,50000000,45000000",
  "short_term_debt,150000000,140000000",
  "payables,120000000,110000000",
].join("\n");

test("the analyst spreads the financials, sets terms, adds collateral, scores the deal and runs the lender gap analysis", async ({ page }) => {
  await signInFresh(page, "analyst@arranger.example.test");
  await page.goto("/staff/deals");
  await page.getByRole("link", { name: /DL-1001/ }).first().click();
  await page.getByRole("link", { name: "Underwriting" }).click();
  // The click returns before the navigation finishes, so wait for the address to change.
  await page.waitForURL(/\/underwriting$/);
  uwUrl = page.url();
  await page.locator('input[name="tenorMonths"]').fill("60");
  await page.locator('select[name="sector"]').selectOption("Castings and forgings");
  await page.getByRole("button", { name: "Save terms" }).click();
  await expect(page.getByText(/tenor 60 months/)).toBeVisible({ timeout: 15_000 });
  await page.locator('textarea[name="csv"]').fill(CSV);
  await page.getByRole("button", { name: "Import statement" }).click();
  await expect(page.getByTestId("ratios")).toContainText("2.5x", { timeout: 15_000 });
  await page.locator("summary", { hasText: "Add collateral" }).click();
  await page.locator('input[name="description"]').fill("Factory land and building (synthetic)");
  await page.locator('input[name="ownerName"]').fill("The company");
  await page.locator('input[name="marketValueRupees"]').fill("120000000");
  await page.getByRole("button", { name: "Add collateral" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Factory land and building" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Run scorecards" }).click();
  await expect(page.getByTestId("score-champion")).toContainText("grade", { timeout: 15_000 });
  await expect(page.getByTestId("score-challenger")).toBeVisible();
  await page.getByRole("button", { name: "Run gap analysis" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Demo Bank Ltd (synthetic)" })).toBeVisible({ timeout: 15_000 });
});

test("an agency values the collateral and the analyst accepts the report", async ({ page }) => {
  await signInFresh(page, "analyst@arranger.example.test");
  await page.goto(uwUrl);
  await page.locator("summary", { hasText: "Give work to an agency" }).click();
  await page.locator('select[name="kind"]').selectOption("valuation");
  await page.locator('select[name="collateralId"]').selectOption({ label: "Factory land and building (synthetic)" });
  await page.locator('input[name="instructions"]').fill("Value the factory land and building at market value");
  await page.getByRole("button", { name: "Send to agency" }).click();
  await expect(page.getByText(/Valuation.*by Demo Valuers/)).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "valuer@valuers.example.test");
  await page.goto("/agency");
  await page.locator('input[name="file"]').setInputFiles({ name: "valuation.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% synthetic valuation\n%%EOF\n") });
  await page.locator('input[name="valuationRupees"]').fill("140000000");
  await page.locator('textarea[name="remarks"]').fill("Market value ₹14 crore (synthetic)");
  await page.getByRole("button", { name: "Submit report" }).click();
  await expect(page.getByText("Submitted", { exact: true })).toBeVisible({ timeout: 15_000 });
  expect((await page.goto("/staff/deals"))?.status()).toBe(404);

  await signInFresh(page, "analyst@arranger.example.test");
  await page.goto(uwUrl);
  await page.getByRole("button", { name: "Accept report" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Factory land and building" })).toContainText("₹14,00,00,000", { timeout: 15_000 });
});
