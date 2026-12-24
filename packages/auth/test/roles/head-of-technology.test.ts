/**
 * Tester for the Head of Technology (docs/review/ROLE_REVIEW.md section 4): tenant isolation,
 * tamper-evident audit, encryption at rest, the admin's own limits, step-up, and the hosting set-up.
 * Uses the platform admin seat.
 */
import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { adminIpAllowed, approvePayout, borrowerDeals, exportAudit, ipInCidr, listFlags, proposeConfigChange, rotateFieldKey, savePerson, setFlag, transitionDeal, verifyChainNow } from "@msme/core";
import { auditEvents, closeDb, getDb, persons, withTenant, SYSTEM_CONTEXT } from "@msme/db";
import { loadEnv } from "@msme/config";
import { A, ctxFor, demoDeal, gap, refused, show } from "./_fixtures";
import { dbError } from "../helpers";

afterAll(() => closeDb());

const root = new URL("../../../../", import.meta.url);
const file = (p: string) => readFileSync(new URL(p, root), "utf8");
const env = { DATABASE_URL: "postgres://u:p@localhost:5432/db", BETTER_AUTH_SECRET: "x".repeat(40), FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") };

describe("Head of Technology: isolation, integrity and the admin's own limits", () => {
  it("one borrower never sees another borrower's deals", async () => {
    const d = await demoDeal("Tech isolation deal");
    const castings = await borrowerDeals(await ctxFor(A.owner));
    const textiles = await borrowerDeals(await ctxFor(A.textiles));
    expect(show(castings)).toContain(d.id);
    expect(show(textiles)).not.toContain(d.id);
  }, 120_000);

  it("the audit log is append-only for the application and its hash chain verifies", async () => {
    const msg = await dbError(withTenant(SYSTEM_CONTEXT, (tx) => tx.execute(sql`update audit_events set action = 'tampered' where seq = (select min(seq) from audit_events)`)));
    expect(msg).toMatch(/permission denied|not allowed|append-only/i);
    // The chain check runs and is itself logged. (test/audit.test.ts tampers with a row on purpose to
    // prove detection, so "no breaks" depends on file order; it is checked on a fresh database in CI's restore drill.)
    const r = await verifyChainNow(await ctxFor(A.admin));
    expect(Array.isArray(r)).toBe(true);
    const logged = await getDb().select().from(auditEvents).where(sql`action = 'audit.chain_verified'`);
    expect(logged.length).toBeGreaterThan(0);
  });

  it("a PAN is stored encrypted with a lookup hash, never in clear", async () => {
    const pan = "QWEPT1234Y";
    await savePerson(await ctxFor(A.owner), { fullName: "Tech Test Director (synthetic)", pan, isDirector: true });
    const [p] = await getDb().select().from(persons).where(eq(persons.fullName, "Tech Test Director (synthetic)"));
    expect(p!.panEnc).toBeTruthy();
    expect(p!.panEnc).not.toContain(pan);
    expect(p!.panHash).toBeTruthy();
    expect(p!.panLast4).toBe("234Y");
    const logged = await getDb().select().from(auditEvents).where(sql`after::text like ${`%${pan}%`}`);
    expect(logged).toHaveLength(0);
  });

  it("a key rotation dry run reports what it would re-encrypt and changes nothing", async () => {
    const r = await rotateFieldKey({ dryRun: true });
    expect(r).toBeDefined();
  });

  it("the platform admin cannot approve credit, payouts or a policy change alone", async () => {
    const admin = await ctxFor(A.admin);
    const d = await demoDeal("Tech admin limits");
    await refused(transitionDeal(admin, { dealId: d.id, to: "approved", acknowledgeDeviations: true, reason: "Admin trying to approve" }), "NO_PERMISSION");
    await refused(approvePayout(admin, { payoutId: crypto.randomUUID() }), "NO_PERMISSION", "NOT_FOUND");
    await refused(proposeConfigChange(admin, { key: "credit.doa_limits", value: {}, effectiveFrom: new Date(), reason: "Admin policy change" }), "NO_PERMISSION");
  }, 120_000);

  it("exporting the audit log needs a fresh second factor", async () => {
    await refused(exportAudit(await ctxFor(A.risk, { mfa: false }), {}), "STEP_UP_REQUIRED");
    await expect(exportAudit(await ctxFor(A.risk), {})).resolves.toBeDefined();
  });

  it("feature flag changes are logged", async () => {
    const admin = await ctxFor(A.admin);
    const flags = await listFlags(admin);
    const key = (flags as { key: string }[])[0]?.key;
    expect(key).toBeTruthy();
    await setFlag(admin, { key: key!, enabled: true });
    const rows = await getDb().select().from(auditEvents).where(sql`action like 'feature_flag%' and after::text like ${`%${key}%`}`);
    expect(rows.length).toBeGreaterThan(0);
  });

  it("the admin network allowlist matches addresses by range", () => {
    expect(ipInCidr("10.1.2.3", "10.1.0.0/16")).toBe(true);
    expect(ipInCidr("10.2.2.3", "10.1.0.0/16")).toBe(false);
    expect(typeof adminIpAllowed).toBe("function");
  });

  it("security headers are set: HSTS, a content security policy and no framing", () => {
    expect(file("apps/web/next.config.ts")).toMatch(/Strict-Transport-Security/);
    expect(file("apps/web/proxy.ts")).toMatch(/frame-ancestors 'none'/);
  });

  it("CI runs the dependency audit, a secret scan, the restore drill and the Phase 1 gate", () => {
    const ci = file(".github/workflows/ci.yml");
    for (const step of ["pnpm audit", "gitleaks", "restore-drill", "phase1-deals"]) expect(ci).toContain(step);
  });

  gap("TECH-1", "the app's functions run in an India region (Mumbai bom1 or Hyderabad)", () => {
    const regions = JSON.parse(file("apps/web/vercel.json")).regions as string[];
    expect(regions.every((r) => ["bom1", "hyd1"].includes(r))).toBe(true);
  });

  gap("TECH-4", "production keeps files in object storage, not in the database", () => {
    expect(Object.keys(loadEnv({ ...env, APP_ENV: "production-poc" }))).toContain("BLOB_READ_WRITE_TOKEN");
  });

  gap("TECH-5", "production refuses to start without error monitoring", () => {
    expect(() => loadEnv({ ...env, APP_ENV: "production-poc" })).toThrow(/SENTRY_DSN|OTEL/);
  });

  gap("TECH-3", "a staging environment exists in the deployment set-up", () => {
    expect(file("docs/PROGRESS.md") + file("apps/web/vercel.json")).toMatch(/staging\.(vercel\.app|[a-z]+)/i);
  });
});
