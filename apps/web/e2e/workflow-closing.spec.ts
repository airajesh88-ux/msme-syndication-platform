import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M11: the seeded "Paint shop automation" deal is at closing with one condition open and Demo Bank allocated. */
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
const dealId = async () => ((await db.query("select id from deals where name = 'Paint shop automation (synthetic)'")).rows[0] as { id: string }).id;

test("closing condition met, the bank confirms its disbursement, the invoice follows the mandate letter and is paid", async ({ page }) => {
  const id = await dealId();
  await signInFresh(page, "structuring@arranger.example.test");
  await page.goto(`/staff/deals/${id}/closing`);
  const open = page.getByRole("row").filter({ hasText: "Insurance endorsed" });
  await open.getByPlaceholder("Evidence or reason").fill("Endorsement copy received (synthetic)");
  await open.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Insurance endorsed" })).toContainText("Met", { timeout: 15_000 });
  await expect(page.getByText(/Raised automatically/)).toBeVisible();

  await signInFresh(page, "lender.credit@bank.example.test");
  await page.goto(`/lender/deals/${id}`);
  await page.getByLabel("Date").fill(new Date().toISOString().slice(0, 10));
  await page.getByLabel("Bank reference (UTR)").fill("UTR-E2E-0001");
  await page.getByRole("button", { name: "Confirm disbursement" }).click();
  await expect(page.getByText(/You confirmed disbursing ₹3,50,00,000/)).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "finance@arranger.example.test");
  await page.goto("/staff/finance");
  // 1% of ₹3.5 crore = ₹3,50,000, plus 18% GST = ₹4,13,000.
  const row = page.getByRole("row").filter({ hasText: "₹4,13,000" });
  await expect(row).toContainText("issued");
  await row.getByLabel("Amount received").fill("413000");
  await row.getByLabel("Received on").fill(new Date().toISOString().slice(0, 10));
  await row.getByLabel("Bank reference").fill("NEFT-E2E-1");
  await row.getByRole("button", { name: "Record receipt" }).click();
  await expect(page.getByRole("row").filter({ hasText: "₹4,13,000" })).toContainText("paid", { timeout: 15_000 });

  await signInFresh(page, "owner@castings.example.test");
  await page.goto("/borrower/invoices");
  await expect(page.getByText(/₹4,13,000 including GST/)).toBeVisible();
});
