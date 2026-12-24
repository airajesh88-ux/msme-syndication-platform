import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, signInPassword } from "./helpers";

/** M12: the seeded "CNC machining centre" loan is in monitoring with a DSCR breach in Q3 and a Q2 lender report waiting for release. */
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
const dealId = async () => ((await db.query("select id from deals where name = 'CNC machining centre (synthetic)'")).rows[0] as { id: string }).id;

test("the portfolio analyst sees the breach and cannot release its own report; the credit head releases it and the bank reads it", async ({ page }) => {
  const id = await dealId();
  await signInFresh(page, "portfolio@arranger.example.test");
  await page.goto(`/staff/deals/${id}/monitoring`);
  await expect(page.getByText("On watchlist", { exact: true })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "DSCR 0.79 breaches the minimum" })).toBeVisible();
  await page.getByRole("button", { name: "Release to lenders" }).click();
  await expect(page.getByText("You prepared this report, so someone else must release it")).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "lender.credit@bank.example.test");
  await page.goto("/lender/portfolio");
  await expect(page.getByText(/CNC machining centre/)).toBeVisible();
  await expect(page.getByText(/^2026-Q2, released/)).toHaveCount(0);

  await signInFresh(page, "head@arranger.example.test");
  await page.goto(`/staff/deals/${id}/monitoring`);
  await page.getByRole("button", { name: "Release to lenders" }).click();
  // The release form goes once the report is released, so check the row rather than the form's message.
  await expect(page.getByRole("row").filter({ hasText: "2026-Q2" }).filter({ hasText: "Prakash Portfolio" })).toContainText("Released", { timeout: 15_000 });

  await signInFresh(page, "lender.credit@bank.example.test");
  await page.goto("/lender/portfolio");
  await page.getByText(/^2026-Q2, released/).click();
  await expect(page.getByText(/both covenants met with headroom/)).toBeVisible();
});

test("a borrower raises a complaint and gets a reference; risk resolves it and the borrower sees the resolution", async ({ page }) => {
  await signInFresh(page, "owner@castings.example.test");
  await page.goto("/grievances");
  await page.getByLabel("About").selectOption("fees");
  await page.getByLabel("What happened").fill("The invoice arrived before we had received the full loan amount.");
  await page.getByRole("button", { name: "Raise complaint" }).click();
  await expect(page.getByText(/Complaint GR-\d{6}-[0-9A-F]{4} raised/)).toBeVisible({ timeout: 15_000 });

  await signInFresh(page, "risk@arranger.example.test");
  await page.goto("/staff/compliance");
  const row = page.getByRole("row").filter({ hasText: "before we had received the full loan" });
  await row.getByLabel("Complaint status").selectOption("resolved");
  await row.getByLabel("Resolution").fill("The fee is invoiced only after the last lender confirms; this one followed that rule.");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("row").filter({ hasText: "before we had received the full loan" })).toContainText("resolved", { timeout: 15_000 });

  await signInFresh(page, "owner@castings.example.test");
  await page.goto("/grievances");
  await expect(page.getByText(/invoiced only after the last lender confirms/)).toBeVisible();
});
