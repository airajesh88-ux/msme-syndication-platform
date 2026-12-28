/**
 * Seeds reference data (roles, permissions, configuration) and SYNTHETIC organisations
 * and users. No real borrower, lender or personal data anywhere (SPEC 13.2).
 *
 *   pnpm db:seed            reference data + synthetic demo data
 *   SEED_REFERENCE_ONLY=1   reference data only
 */
import { and, eq, sql } from "drizzle-orm";
import { ALL_PERMISSIONS, ALL_ROLES, PERMISSIONS, ROLES, seededPermissionsFor, type RoleKey } from "@msme/authz";
import { completeTask, sendMandateLetter, signMandateLetter, CONFIG_ITEMS, CONTROL_REGISTER, VENDOR_SEED, createDeal, createLead, loadPrincipal, referralAgreementText, sha256, transitionDeal, type RequestContext } from "@msme/core";
import {
  authAccount,
  authUser,
  closeDb,
  configItems,
  configVersions,
  getDb,
  memberships,
  organizations,
  permissions,
  rolePermissions,
  controls,
  deals,
  leads,
  referralAgreements,
  referralPartners,
  tasks,
  workflowInstances,
  roles,
  type OrgType,
  vendors,
} from "@msme/db";
import { getAuth } from "../src/auth";
import { ensureOwnerInvitation } from "../src/owner";
import { completeDemoOnboarding } from "./demo-onboarding";
import { seedLenders } from "./demo-lenders";
import { seedMemoDemo } from "./demo-memo";
export { seedLenders };

export async function seedReference() {
  const db = getDb();
  const known = new Set((await db.select({ key: permissions.key }).from(permissions)).map((r) => r.key));
  for (const key of ALL_PERMISSIONS) {
    const p = PERMISSIONS[key];
    await db.insert(permissions).values({ key, description: p.description, stepUp: p.stepUp }).onConflictDoUpdate({ target: permissions.key, set: { description: p.description, stepUp: p.stepUp } });
  }
  const knownRoles = new Set((await db.select({ key: roles.key }).from(roles)).map((r) => r.key));
  for (const key of ALL_ROLES) {
    const r = ROLES[key];
    await db.insert(roles).values({ key, orgType: r.orgType, name: r.name, description: r.description, privileged: r.privileged }).onConflictDoUpdate({ target: roles.key, set: { name: r.name, description: r.description, privileged: r.privileged, orgType: r.orgType } });
  }
  // Role mappings are seeded once; later changes go through maker and checker and are not overwritten.
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(rolePermissions);
  if (n === 0) {
    for (const role of ALL_ROLES) {
      const rows = seededPermissionsFor(role).map((p) => ({ roleKey: role, permissionKey: p }));
      if (rows.length) await db.insert(rolePermissions).values(rows).onConflictDoNothing();
    }
  } else {
    // A permission added in a later milestone gets its default roles once, when it first appears.
    // Existing mappings are left alone, because changes to them go through maker and checker.
    // A role added in a later release gets all of its default permissions once, when it first appears.
    const added = ALL_PERMISSIONS.filter((p) => !known.has(p));
    for (const role of ALL_ROLES) {
      const isNewRole = !knownRoles.has(role);
      const rows = seededPermissionsFor(role).filter((p) => isNewRole || added.includes(p)).map((p) => ({ roleKey: role, permissionKey: p }));
      if (rows.length) await db.insert(rolePermissions).values(rows).onConflictDoNothing();
    }
  }
  for (const c of CONTROL_REGISTER) {
    const v = { name: c.name, objective: c.objective, ownerRole: c.ownerRole, frequency: c.frequency, kind: c.kind, status: c.status, linkedJob: c.linkedJob ?? null, milestone: c.milestone ?? null };
    await db.insert(controls).values({ code: c.code, ...v }).onConflictDoUpdate({ target: controls.code, set: v });
  }
  for (const v of VENDOR_SEED) await db.insert(vendors).values({ ...v }).onConflictDoNothing();
  for (const item of CONFIG_ITEMS) {
    await db.insert(configItems).values({ key: item.key, description: item.description, category: item.category, schemaName: item.schemaName }).onConflictDoNothing();
    const existing = await db.select().from(configVersions).where(eq(configVersions.key, item.key)).limit(1);
    if (!existing.length) {
      await db.insert(configVersions).values({ key: item.key, version: 1, value: item.initial as object, effectiveFrom: new Date("2026-01-01T00:00:00Z"), status: "approved" });
    }
  }
}

const ORGS: { key: string; type: OrgType; name: string }[] = [
  { key: "platform", type: "platform", name: "Arranger Platform (demo)" },
  { key: "lender1", type: "lender", name: "Demo Bank Ltd (synthetic)" },
  { key: "lender2", type: "lender", name: "Demo NBFC Finance (synthetic)" },
  { key: "borrower1", type: "borrower", name: "Precision Castings Pvt Ltd (synthetic)" },
  { key: "borrower2", type: "borrower", name: "Shakti Textiles (synthetic)" },
  { key: "partner1", type: "partner", name: "Demo CA Associates (synthetic)" },
  { key: "agency1", type: "agency", name: "Demo Valuers LLP (synthetic)" },
];

/** Synthetic users. Emails use the reserved .test domain. */
export const SEED_USERS: { email: string; name: string; org: string; role: RoleKey; limitPaise?: bigint }[] = [
  { email: "admin@arranger.example.test", name: "Asha Admin", org: "platform", role: "platform_admin" },
  { email: "admin2@arranger.example.test", name: "Bharat Admin", org: "platform", role: "platform_admin" },
  { email: "rm@arranger.example.test", name: "Ravi RM", org: "platform", role: "relationship_manager" },
  { email: "analyst@arranger.example.test", name: "Anita Analyst", org: "platform", role: "credit_analyst" },
  { email: "officer@arranger.example.test", name: "Omkar Officer", org: "platform", role: "credit_officer", limitPaise: 1_000_000_000n },
  { email: "committee@arranger.example.test", name: "Chitra Committee", org: "platform", role: "credit_committee_member" },
  { email: "head@arranger.example.test", name: "Harish Head", org: "platform", role: "credit_head", limitPaise: 5_000_000_000n },
  { email: "structuring@arranger.example.test", name: "Sonal Structuring", org: "platform", role: "structuring_lead" },
  { email: "portfolio@arranger.example.test", name: "Prakash Portfolio", org: "platform", role: "portfolio_analyst" },
  { email: "finance@arranger.example.test", name: "Farah Finance", org: "platform", role: "finance_ops" },
  { email: "finance2@arranger.example.test", name: "Feroz Finance", org: "platform", role: "finance_ops" },
  { email: "risk@arranger.example.test", name: "Rekha Risk", org: "platform", role: "risk_compliance" },
  { email: "auditor@arranger.example.test", name: "Arun Auditor", org: "platform", role: "auditor" },
  { email: "support@arranger.example.test", name: "Sunil Support", org: "platform", role: "support" },
  { email: "ceo@arranger.example.test", name: "Chandra CEO", org: "platform", role: "c_level_executive" },
  { email: "lender.admin@bank.example.test", name: "Leela Lender", org: "lender1", role: "lender_admin" },
  { email: "lender.credit@bank.example.test", name: "Kiran Credit", org: "lender1", role: "lender_credit" },
  { email: "lender.admin@nbfc.example.test", name: "Neha NBFC", org: "lender2", role: "lender_admin" },
  { email: "owner@castings.example.test", name: "Bala Borrower", org: "borrower1", role: "borrower_admin" },
  { email: "accounts@castings.example.test", name: "Fatima Finance", org: "borrower1", role: "borrower_finance" },
  { email: "owner@textiles.example.test", name: "Tara Textiles", org: "borrower2", role: "borrower_admin" },
  { email: "partner@ca.example.test", name: "Pooja Partner", org: "partner1", role: "partner_user" },
  { email: "valuer@valuers.example.test", name: "Vikram Valuer", org: "agency1", role: "agency_user" },
];

export async function seedSynthetic(password: string) {
  const db = getDb();
  const orgIds: Record<string, string> = {};
  for (const o of ORGS) {
    const [found] = await db.select().from(organizations).where(eq(organizations.name, o.name));
    if (found) orgIds[o.key] = found.id;
    else {
      const [created] = await db.insert(organizations).values({ type: o.type, name: o.name, isSynthetic: true }).returning();
      orgIds[o.key] = created!.id;
    }
  }
  const ctx = await getAuth().$context;
  const hash = await ctx.password.hash(password);
  for (const u of SEED_USERS) {
    let [user] = await db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, u.email));
    if (!user) {
      const created = await ctx.internalAdapter.createUser({ email: u.email, name: u.name, emailVerified: true }, { method: "admin" });
      await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: "credential", accountId: created.id, password: hash });
      user = { id: created.id };
    } else {
      // Synthetic accounts always use the current SEED_PASSWORD, so changing it in the
      // host's settings and redeploying takes effect. Also clears any sign-in lockout.
      await db
        .update(authAccount)
        .set({ password: hash, updatedAt: new Date() })
        .where(and(eq(authAccount.userId, user.id), eq(authAccount.providerId, "credential")));
      await db.update(authUser).set({ failedSignInCount: 0, lockedUntil: null }).where(eq(authUser.id, user.id));
    }
    // Only the first time: a demo role that staff removed (any status) stays removed on later deploys.
    // (The unique index covers active rows only, so onConflictDoNothing alone gave a removed role back.)
    const [had] = await db
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.orgId, orgIds[u.org]!), eq(memberships.userId, user.id), eq(memberships.roleKey, u.role)))
      .limit(1);
    if (!had) {
      await db
        .insert(memberships)
        .values({ orgId: orgIds[u.org]!, userId: user.id, roleKey: u.role, approvalLimitPaise: u.limitPaise ?? null })
        .onConflictDoNothing();
    }
  }
  return { orgs: Object.keys(orgIds).length, users: SEED_USERS.length };
}

/** Synthetic sample deals at different stages, so the pipeline is not empty. Created once. */
const SAMPLE_DEALS = [
  { name: "Capacity expansion: new furnace line", borrower: "Precision Castings Pvt Ltd (synthetic)", amountRupees: 45_000_000, loanType: "Machinery finance", stage: "analysis" },
  { name: "Working capital renewal", borrower: "Shakti Textiles (synthetic)", amountRupees: 8_000_000, loanType: "Working capital", stage: "qualified" },
  { name: "Term loan for warehouse", borrower: "Precision Castings Pvt Ltd (synthetic)", amountRupees: 15_000_000, loanType: "Term loan", stage: "lead" },
] as const;
const STAGE_PATH = ["lead", "qualified", "mandated", "onboarding", "analysis"];
const ACTOR_BY_ROLE: Record<string, string> = {
  relationship_manager: "rm@arranger.example.test",
  borrower_admin: "owner@castings.example.test",
  borrower_finance: "accounts@castings.example.test",
};

export async function seedSampleDeals() {
  const db = getDb();
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(deals);
  if (n > 0) return { deals: 0 };
  const ctxOf = async (email: string): Promise<RequestContext> => {
    const [u] = await db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email));
    const p = await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() });
    return { principal: p!, meta: { requestId: "seed" } };
  };
  const rm = await ctxOf("rm@arranger.example.test");
  let created = 0;
  for (const d of SAMPLE_DEALS) {
    const [b] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.name, d.borrower));
    if (!b) continue;
    const deal = await createDeal(rm, { name: d.name, borrowerOrgId: b.id, amountRupees: d.amountRupees, loanType: d.loanType });
    created++;
    for (const to of STAGE_PATH.slice(1, STAGE_PATH.indexOf(d.stage) + 1)) {
      const [wf] = await db.select().from(workflowInstances).where(eq(workflowInstances.entityId, deal.id));
      if (wf!.state === "onboarding") await completeDemoOnboarding(deal.id, d.borrower);
      if (wf!.state === "qualified") {
        const letter = await sendMandateLetter(rm, deal.id);
        const signer = d.borrower.startsWith("Shakti") ? "owner@textiles.example.test" : "owner@castings.example.test";
        await signMandateLetter(await ctxOf(signer), { letterId: letter.id, fullName: "Sample signatory", confirm: true });
      }
      const open = await db.select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.workflowState, wf!.state), eq(tasks.status, "open"), eq(tasks.required, true)));
      for (const t of open) {
        // The textiles borrower's own admin completes its tasks.
        const email = t.assigneeRole === "borrower_admin" && d.borrower.startsWith("Shakti") ? "owner@textiles.example.test" : ACTOR_BY_ROLE[t.assigneeRole];
        if (email) await completeTask(await ctxOf(email), { taskId: t.id, note: "Sample data" });
      }
      await transitionDeal(rm, { dealId: deal.id, to });
    }
  }
  return { deals: created };
}

/** The demo referral partner gets a code and an agreement to accept; two sample leads for the RM. Created once. */
export async function seedCrm() {
  const db = getDb();
  let partners = 0;
  const [partnerOrg] = await db.select().from(organizations).where(eq(organizations.name, "Demo CA Associates (synthetic)"));
  if (partnerOrg) {
    const [existing] = await db.select({ id: referralPartners.id }).from(referralPartners).where(eq(referralPartners.orgId, partnerOrg.id));
    if (!existing) {
      const code = "RP-DEMO1";
      const [p] = await db.insert(referralPartners).values({ orgId: partnerOrg.id, code, feeBps: 25 }).returning();
      const body = referralAgreementText({ partnerName: partnerOrg.name, code, feeBps: 25, issuedAt: new Date(), version: 1 });
      await db.insert(referralAgreements).values({ partnerId: p!.id, orgId: partnerOrg.id, docVersion: 1, feeBps: 25, body, sha256: sha256(body) });
      partners = 1;
    }
  }
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(leads);
  let leadCount = 0;
  if (n === 0) {
    const [u] = await db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, "rm@arranger.example.test"));
    const p = u ? await loadPrincipal({ userId: u.id, mfaVerifiedAt: new Date() }) : null;
    if (p) {
      const rm: RequestContext = { principal: p, meta: { requestId: "seed" } };
      await createLead(rm, { companyName: "Sunrise Auto Components (synthetic)", contactName: "Meera Iyer", contactEmail: "meera@sunrise-auto.example.test", contactPhone: "9000000001", city: "Pune", sector: "Auto components", turnoverBand: "₹25–100 crore", requestedAmountRupees: 60_000_000, purpose: "New CNC machining line" });
      await createLead(rm, { companyName: "Ganga Food Processors (synthetic)", contactName: "Arjun Rao", contactEmail: "arjun@ganga-foods.example.test", city: "Indore", sector: "Food processing", turnoverBand: "₹5–25 crore", requestedAmountRupees: 20_000_000, purpose: "Cold storage expansion" });
      leadCount = 2;
    }
  }
  return { partners, leads: leadCount };
}

async function main() {
  await seedReference();
  console.log(JSON.stringify({ level: "info", msg: "reference data seeded" }));
  // The owner's own admin account comes from an emailed link, not a shared password (onboarding redesign).
  await ensureOwnerInvitation().catch((e) => console.warn(JSON.stringify({ level: "warn", msg: "owner set-up link not sent", error: e instanceof Error ? e.message : String(e) })));
  if (process.env.SEED_REFERENCE_ONLY === "1") return;
  const password = process.env.SEED_PASSWORD ?? localDemoPassword(process.env);
  if (!password || password.length < 12 || password.length > 128) {
    // Sign-in accepts 12 to 128 characters, so a seed password outside that range could never be used.
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "synthetic users not seeded: SEED_PASSWORD must be 12 to 128 characters",
        length: password?.length ?? 0,
      }),
    );
    return;
  }
  const r = await seedSynthetic(password);
  const sample = await seedSampleDeals();
  const crm = await seedCrm();
  const lenderSeed = await seedLenders();
  const memoSeed = await seedMemoDemo();
  console.log(JSON.stringify({ level: "info", msg: "synthetic data seeded", ...r, ...sample, ...crm, ...lenderSeed, ...memoSeed }));
}

/**
 * The published demo password is only ever used for a database on this machine: APP_ENV must say
 * local or test (it is not assumed), NODE_ENV must not be production, and DATABASE_URL must point
 * at a loopback host. Anywhere else the synthetic users need an explicit SEED_PASSWORD, so running
 * the seed against a hosted database by mistake cannot reset every demo account, the platform
 * admin included, to a password that is public in this repository.
 */
export function localDemoPassword(env: Record<string, string | undefined>): string | undefined {
  if (env.APP_ENV !== "local" && env.APP_ENV !== "test") return undefined;
  if (env.NODE_ENV === "production") return undefined;
  let host = "";
  try {
    host = new URL(env.DATABASE_URL ?? "").hostname;
  } catch {
    return undefined;
  }
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) return undefined;
  return "Synthetic-Pass-2026!";
}

if (process.argv[1]?.endsWith("seed.ts")) {
  main()
    .then(() => closeDb())
    .catch(async (e) => {
      console.error(e);
      await closeDb();
      process.exit(1);
    });
}
