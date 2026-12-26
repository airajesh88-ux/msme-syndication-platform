import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getDb, ipAllowlist, memberships, organizations, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { dbError, orgId, userId } from "./helpers";

afterAll(() => closeDb());

describe("row-level security (M0 acceptance)", () => {
  it("blocks a cross-tenant query", async () => {
    const lender = await orgId("Demo Bank Ltd (synthetic)");
    const borrower = await orgId("Precision Castings Pvt Ltd (synthetic)");
    const lenderUser = await userId("lender.admin@bank.example.test");
    const rows = await withTenant({ userId: lenderUser, orgId: lender, platform: false }, (tx) => tx.select().from(memberships));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.orgId === lender)).toBe(true);
    // Even an explicit filter for the other tenant returns nothing.
    const other = await withTenant({ userId: lenderUser, orgId: lender, platform: false }, (tx) =>
      tx.execute(sql`select count(*)::int as n from memberships where org_id = ${borrower}`),
    );
    expect((other.rows[0] as { n: number }).n).toBe(0);
  });

  it("blocks cross-tenant writes", async () => {
    const lender = await orgId("Demo Bank Ltd (synthetic)");
    const borrower = await orgId("Precision Castings Pvt Ltd (synthetic)");
    const lenderUser = await userId("lender.admin@bank.example.test");
    expect(
      await dbError(
        withTenant({ userId: lenderUser, orgId: lender, platform: false }, (tx) =>
          tx.insert(memberships).values({ orgId: borrower, userId: lenderUser, roleKey: "borrower_finance" }),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it("external users see only their own organisation", async () => {
    const lender = await orgId("Demo Bank Ltd (synthetic)");
    const lenderUser = await userId("lender.admin@bank.example.test");
    const orgs = await withTenant({ userId: lenderUser, orgId: lender, platform: false }, (tx) => tx.select().from(organizations));
    expect(orgs.map((o) => o.id)).toEqual([lender]);
  });

  it("only platform contexts can read the admin IP allowlist", async () => {
    const [row] = await getDb().insert(ipAllowlist).values({ cidr: "198.51.100.0/24", note: "rls test office" }).returning();
    try {
      const lender = await orgId("Demo Bank Ltd (synthetic)");
      const lenderUser = await userId("lender.admin@bank.example.test");
      const outside = await withTenant({ userId: lenderUser, orgId: lender, platform: false }, (tx) => tx.select().from(ipAllowlist));
      expect(outside).toHaveLength(0);
      const staff = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select().from(ipAllowlist));
      expect(staff.some((r) => r.id === row!.id)).toBe(true);
    } finally {
      await getDb().delete(ipAllowlist).where(sql`id = ${row!.id}`);
    }
  });

  it("platform staff see all tenants", async () => {
    const platform = await orgId("Arranger Platform (demo)");
    const admin = await userId("admin@arranger.example.test");
    const orgs = await withTenant({ userId: admin, orgId: platform, platform: true }, (tx) => tx.select().from(organizations));
    const all = await getDb().select().from(organizations);
    expect(orgs.length).toBe(all.length);
    expect(orgs.length).toBeGreaterThanOrEqual(7);
  });

  it("the app role cannot insert into, update or delete the audit log directly", async () => {
    const ctx = { userId: null, orgId: null, platform: true };
    expect(await dbError(withTenant(ctx, (tx) => tx.execute(sql`insert into audit_events(id, occurred_at, action, entity_type, prev_hash, hash) values (gen_random_uuid(), now(), 'x', 'y', 'a', 'b')`)))).toMatch(/permission denied/);
    expect(await dbError(withTenant(ctx, (tx) => tx.execute(sql`delete from audit_events`)))).toMatch(/permission denied/);
    expect(await dbError(withTenant(ctx, (tx) => tx.execute(sql`update audit_events set action = 'x'`)))).toMatch(/permission denied/);
  });
});
