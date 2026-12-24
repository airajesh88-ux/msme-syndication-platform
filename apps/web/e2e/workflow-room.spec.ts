import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M10: the seeded "Press line upgrade" deal has a teaser waiting for Demo Bank. */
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
const dealId = async () => ((await db.query("select id from deals where name = 'Press line upgrade (synthetic)'")).rows[0] as { id: string }).id;

test("the bank reads an anonymous teaser, signs the NDA and only then sees who the borrower is", async ({ page }) => {
  await signInFresh(page, "lender.admin@bank.example.test");
  await page.goto("/lender/deals");
  await expect(page.getByTestId("teaser").first()).toContainText("Castings and forgings");
  await expect(page.getByText("Precision Castings")).toHaveCount(0);
  await page.getByLabel("Your full name").fill("Leela Lender");
  await page.getByLabel(/I sign this agreement/).check();
  await page.getByRole("button", { name: "Sign the NDA and open the deal room" }).click();
  await page.locator(`a[href="/lender/deals/${await dealId()}"]`).filter({ hasText: /Open the deal room/ }).click({ timeout: 15_000 });
  await expect(page.getByText(/Borrower: Precision Castings/)).toBeVisible();
});

test("staff share the information memorandum; the lender's download is watermarked and logged", async ({ page }) => {
  const id = await dealId();
  await signInFresh(page, "structuring@arranger.example.test");
  await page.goto(`/staff/deals/${id}/room`);
  await expect(page.getByRole("row").filter({ hasText: "Demo Bank Ltd (synthetic)" }).filter({ hasText: "In the deal room" })).toBeVisible();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByText(/Information memorandum \(memo version 1\)/).first()).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "lender.credit@bank.example.test");
  await page.goto(`/lender/deals/${id}`);
  const href = await page.getByRole("link", { name: /Information memorandum/ }).getAttribute("href");
  const pdf = await page.request.get(href!);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  const text = (await pdf.body()).toString("latin1");
  expect(text).toContain("Demo Bank Ltd \\(synthetic\\)"); // parentheses are escaped inside PDF text
  expect(text).toContain("lender.credit@bank.example.test");
  await page.getByLabel("Ask a question").fill("What share of sales goes to the two auto makers?");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByText("Waiting for the answer.")).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "structuring@arranger.example.test");
  await page.goto(`/staff/deals/${id}/room`);
  await expect(page.getByRole("row").filter({ hasText: "lender.credit@bank.example.test" }).filter({ hasText: "Downloaded" })).toBeVisible();
  await expect(page.getByText(/asked: What share of sales/)).toBeVisible();
});
