/**
 * Seeds reference data (roles, permissions, configuration) and SYNTHETIC organisations
 * and users. No real borrower, lender or personal data anywhere (SPEC 13.2).
 *
 *   pnpm db:seed            reference data + synthetic demo data
 *   SEED_REFERENCE_ONLY=1   reference data only
 */
import { and, eq, sql } from "drizzle-orm";
import { ALL_PERMISSIONS, ALL_ROLES, PERMISSIONS, ROLES, seededPermissionsFor, type RoleKey } from "@msme/authz";
import { CONFIG_ITEMS } from "@msme/core";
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
  roles,
  type OrgType,
} from "@msme/db";
import { getAuth } from "../src/auth";

export async function seedReference() {
  const db = getDb();
  for (const key of ALL_PERMISSIONS) {
    const p = PERMISSIONS[key];
    await db.insert(permissions).values({ key, description: p.description, stepUp: p.stepUp }).onConflictDoUpdate({ target: permissions.key, set: { description: p.description, stepUp: p.stepUp } });
  }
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
  }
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
  { email: "risk@arranger.example.test", name: "Rekha Risk", org: "platform", role: "risk_compliance" },
  { email: "auditor@arranger.example.test", name: "Arun Auditor", org: "platform", role: "auditor" },
  { email: "support@arranger.example.test", name: "Sunil Support", org: "platform", role: "support" },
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
    await db
      .insert(memberships)
      .values({ orgId: orgIds[u.org]!, userId: user.id, roleKey: u.role, approvalLimitPaise: u.limitPaise ?? null })
      .onConflictDoNothing();
  }
  return { orgs: Object.keys(orgIds).length, users: SEED_USERS.length };
}

async function main() {
  await seedReference();
  console.log(JSON.stringify({ level: "info", msg: "reference data seeded" }));
  if (process.env.SEED_REFERENCE_ONLY === "1") return;
  const env = process.env.APP_ENV ?? "local";
  const password = process.env.SEED_PASSWORD ?? (env === "local" || env === "test" ? "Synthetic-Pass-2026!" : undefined);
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
  console.log(JSON.stringify({ level: "info", msg: "synthetic data seeded", ...r }));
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
