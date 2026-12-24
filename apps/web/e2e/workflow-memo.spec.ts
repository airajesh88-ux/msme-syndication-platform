import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M9: the credit head approves a memo within limit; the committee decides one above it. Seeded demo deals. */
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
const dealId = async (name: string) => ((await db.query("select id from deals where name = $1", [name])).rows[0] as { id: string }).id;

test("the credit head reads the verified memo, must acknowledge the deviations, approves and gets the PDF", async ({ page }) => {
  await signInFresh(page, "head@arranger.example.test");
  await page.goto(`/staff/deals/${await dealId("Plant modernisation (synthetic)")}/memo`);
  await expect(page.getByText("Numbers verified")).toBeVisible();
  await expect(page.getByTestId("deviations").getByRole("listitem")).toHaveCount(3);
  await page.getByRole("link", { name: "Short NBFC note" }).click();
  await expect(page.getByRole("heading", { name: "Business and management" })).toHaveCount(0);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText(/Acknowledge the 3 deviation/)).toBeVisible({ timeout: 15_000 });
  await page.getByLabel(/I acknowledge the 3 deviation/).check();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const decisions = page.getByRole("row").filter({ hasText: "Harish Head" });
  await expect(decisions).toContainText("Approved", { timeout: 15_000 });
  const pdf = await page.request.get(await decisions.getByRole("link", { name: "PDF" }).getAttribute("href") ?? "");
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
});

test("above the committee threshold the head opens a meeting and two votes approve it", async ({ page }) => {
  const id = await dealId("Foundry expansion (synthetic)");
  await signInFresh(page, "head@arranger.example.test");
  await page.goto(`/staff/deals/${id}/memo`);
  await expect(page.getByText(/above the committee threshold/)).toBeVisible();
  await page.getByRole("button", { name: "Open a committee meeting" }).click();
  await expect(page.getByText(/0 of 2 votes cast/)).toBeVisible({ timeout: 15_000 });
  await page.getByLabel(/I acknowledge the 4 deviation/).check();
  await page.getByRole("button", { name: "Cast my vote" }).click();
  await expect(page.getByText("You voted approve.")).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "committee@arranger.example.test");
  await page.goto(`/staff/deals/${id}/memo`);
  await page.getByLabel(/I acknowledge the 4 deviation/).check();
  await page.getByLabel("Note (optional)").fill("Cover is ample; watch DSCR");
  await page.getByRole("button", { name: "Cast my vote" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Chitra Committee" })).toContainText("Approved (committee)", { timeout: 15_000 });
  // The analyst can read the decision but has no decision controls.
  await signInFresh(page, "analyst@arranger.example.test");
  await page.goto(`/staff/deals/${id}/memo`);
  await expect(page.getByRole("button", { name: "Cast my vote" })).toHaveCount(0);
  await expect(page.getByText("Approved (committee)")).toBeVisible();
});
