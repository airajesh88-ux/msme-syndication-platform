import { expect, test, type Page } from "@playwright/test";
import { db, enrolTotp, enrolTotpOnPage, latestMail, signInPassword, verifyTotp } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

const EMAIL = "owner@soleforge.example.test";
const PASSWORD = "Sole-Forge-Pass-2026";
const ORG = "Sole Forge Works (synthetic)";
let ceoSecret = "";

async function freshStaffSignIn(page: Page, email: string) {
  await db.query("delete from auth_session where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("delete from auth_two_factor where user_id = (select id from auth_user where email = $1)", [email]);
  await db.query("update auth_user set two_factor_enabled = false, locked_until = null, failed_sign_in_count = 0 where email = $1", [email]);
  await page.context().clearCookies();
  await signInPassword(page, email);
  return enrolTotp(page);
}

async function ceoSignIn(page: Page) {
  await signInPassword(page, "ceo@arranger.example.test");
  await verifyTotp(page, ceoSecret);
}

test("a borrower sends a sign-up for review", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Borrower").check();
  await page.getByLabel("Work email").fill(EMAIL);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText(/We sent a 6-digit code/)).toBeVisible();
  const code = (await latestMail(EMAIL)).match(/\b(\d{6})\b/)![1]!;
  await page.getByLabel("6-digit code from the email").fill(code);
  await page.getByLabel("Your full name").fill("Sanjay Sole");
  await page.getByLabel("Organisation name").fill(ORG);
  await page.getByLabel("Choose a password").fill(PASSWORD);
  await page.getByLabel("Repeat the password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create my account" }).click();
  await expect(page).toHaveURL(/\/welcome/, { timeout: 15_000 });
  await page.getByRole("link", { name: "Set it up" }).click();
  await enrolTotpOnPage(page, PASSWORD);
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByLabel("Organisation name").fill(ORG);
  await page.getByLabel("City").fill("Kolhapur");
  await page.getByLabel("Sector").selectOption("Castings and forgings");
  await page.getByLabel("Yearly turnover").selectOption("₹5–25 crore");
  await page.getByLabel("Loan amount needed (₹)").fill("20000000");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Saved\. You can change these/)).toBeVisible();
  await page.getByRole("button", { name: "I have read and accept these terms" }).click();
  await page.getByRole("button", { name: "Send my profile for review" }).click();
  await expect(page.getByText(/someone on our team is checking it/)).toBeVisible();
});

test("a C-level executive approves it alone and opens the new borrower's page", async ({ page }) => {
  ceoSecret = await freshStaffSignIn(page, "ceo@arranger.example.test");
  await page.goto("/staff/signups");
  await page.getByRole("link", { name: ORG }).click();
  await expect(page.getByText(/As a C-level executive you can approve this alone/)).toBeVisible();
  await page.getByLabel("Why you are approving").first().fill("Met the promoter at the plant; details match");
  await page.getByRole("button", { name: "Approve now (C-level)" }).click();
  // The page re-renders with the decision in place of the forms.
  await expect(page.getByText(/Approved alone by a C-level executive/)).toBeVisible();
  const audit = await db.query("select count(*)::int n from audit_events where action = 'signup.sole_approved'");
  expect(audit.rows[0].n).toBeGreaterThan(0);

  await page.getByRole("link", { name: `Open ${ORG}` }).click();
  await expect(page).toHaveURL(/\/staff\/borrowers\//);
  await expect(page.getByRole("heading", { name: ORG })).toBeVisible();
  await expect(page.getByText("Self sign-up")).toBeVisible();
  await expect(page.getByRole("link", { name: EMAIL }).first()).toBeVisible();
  await expect(page.getByText(/Agreements \(/).first()).toBeVisible();
});

test("lender and partner pages show agreements, contacts and details", async ({ page }) => {
  await ceoSignIn(page);
  await page.goto("/staff/lenders");
  await page.getByRole("link", { name: "Demo Bank Ltd (synthetic)" }).click();
  await expect(page.getByText(/Contacts \(/).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "lender.admin@bank.example.test" }).first()).toBeVisible();
  await expect(page.getByText(/Agreements \(/).first()).toBeVisible();

  await page.goto("/staff/partners");
  await page.getByRole("link", { name: "Demo CA Associates (synthetic)" }).click();
  await expect(page.getByText("Referral agreement").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "partner@ca.example.test" })).toBeVisible();
  await page.getByText("Read").first().click();
  await expect(page.getByText(/REFERRAL AGREEMENT/)).toBeVisible();
});

test("a C-level executive proposes another C-level account for a second person to approve", async ({ page }) => {
  await ceoSignIn(page);
  await page.goto("/staff/executives");
  await expect(page.getByRole("cell", { name: "Chandra CEO" })).toBeVisible();
  await page.getByLabel("Full name").fill("Meera CFO");
  await page.getByLabel("Work email").fill("cfo@arranger.example.test");
  await page.getByLabel("Title").fill("CFO");
  await page.getByLabel("Why").fill("Board appointment on 28 December");
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByText(/Sent for approval/)).toBeVisible();
  const cr = await db.query("select status from change_requests where type = 'invitation.privileged' and payload->>'email' = 'cfo@arranger.example.test'");
  expect(cr.rows[0].status).toBe("pending");
});

test("risk and compliance approves the C-level request, and the invitation goes out", async ({ page }) => {
  await freshStaffSignIn(page, "risk@arranger.example.test");
  await page.goto("/admin/approvals");
  const row = page.getByTestId("change-request").filter({ hasText: "cfo@arranger.example.test" });
  await row.getByPlaceholder("Checker comment").fill("Board minutes seen");
  await row.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("change-request").filter({ hasText: "cfo@arranger.example.test" })).toHaveCount(0);
  expect(await latestMail("cfo@arranger.example.test")).toContain("/invite/");
  const inv = await db.query("select role_key from invitations where email = 'cfo@arranger.example.test'");
  expect(inv.rows[0].role_key).toBe("c_level_executive");
});
