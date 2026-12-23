import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M3: a deal created and moved in the browser, tasks worked from the inbox, and the controls hub. */
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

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

let dealCode = "";
const dealName = `E2E deal ${Date.now()} (synthetic)`;

test("RM creates a deal; the stage waits for its task; the RM does it from Tasks and moves the deal on", async ({ page }) => {
  await signInFresh(page, "rm@arranger.example.test");
  await page.goto("/staff/deals");
  await page.locator("input[name=\"name\"]").fill(dealName);
  await page.locator("select[name=\"borrowerOrgId\"]").selectOption({ label: "Precision Castings Pvt Ltd (synthetic)" });
  await page.locator("input[name=\"amountRupees\"]").fill("25000000");
  await page.getByRole("button", { name: "Create deal" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(dealName);
  dealCode = (await page.getByRole("heading", { level: 1 }).innerText()).split(" · ")[0]!.trim();
  await expect(page.getByText("This stage waits for: Qualify the lead against credit policy")).toBeVisible();
  const dealUrl = page.url();

  // Moving on before the task is done is refused.
  await page.getByRole("button", { name: "Move to Qualified" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Finish these tasks first" })).toBeVisible();

  await page.goto("/tasks");
  const task = page.getByTestId("task").filter({ hasText: dealCode }).filter({ hasText: "Qualify the lead" });
  await task.getByLabel("What was done").fill("Meets the credit policy in E2E");
  await task.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByTestId("task").filter({ hasText: dealCode }).filter({ hasText: "Qualify the lead" })).toHaveCount(0, { timeout: 15_000 });

  await page.goto(dealUrl);
  await page.getByRole("button", { name: "Move to Qualified" }).click();
  // The page redraws at the new stage, so its move buttons and the borrower's task appear.
  await expect(page.getByRole("button", { name: "Move to Mandated" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("row").filter({ hasText: "Share your company profile" })).toBeVisible();
});

test("the borrower sees and completes its own task, and cannot open the deal pipeline", async ({ page }) => {
  await signInFresh(page, "owner@castings.example.test");
  await page.goto("/tasks");
  const task = page.getByTestId("task").filter({ hasText: dealCode }).filter({ hasText: "Share your company profile" });
  await expect(task).toBeVisible();
  await task.getByRole("button", { name: "Take it" }).click();
  await ok(page, "It's yours now.");
  const mine = page.getByTestId("task").filter({ hasText: dealCode }).filter({ hasText: "Share your company profile" });
  await expect(mine.getByText("assigned to you")).toBeVisible();
  await mine.getByLabel("What was done").fill("Profile shared");
  await mine.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByText("Recently done by you")).toBeVisible({ timeout: 15_000 });
  const r = await page.goto("/staff/deals");
  expect(r?.status()).toBe(404);
});

test("risk records a failed control test, sees the exception and the indicators; an RM sees no controls hub", async ({ page }) => {
  await signInFresh(page, "risk@arranger.example.test");
  await page.goto("/admin/controls");
  const row = page.getByRole("row").filter({ hasText: "ACC-01" });
  await row.getByLabel("Result").selectOption("fail");
  await row.getByLabel("What you tested and found").fill("E2E: one leaver still had access");
  await row.getByRole("button", { name: "Record" }).click();
  await ok(page, "Test recorded.");
  await page.goto("/admin/exceptions");
  await expect(page.getByRole("row").filter({ hasText: "Control test failed: ACC-01" })).toBeVisible();
  await page.goto("/admin/kris");
  await expect(page.getByTestId("kri-open_exceptions")).toBeVisible();

  await signInFresh(page, "rm@arranger.example.test");
  const r = await page.goto("/admin/exceptions");
  expect(r?.status()).toBe(404);
});
