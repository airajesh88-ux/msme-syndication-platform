import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { authAccount, authUser, getDb } from "@msme/db";
import { getAuth } from "../src/auth";
import { localDemoPassword, seedSynthetic } from "../scripts/seed";

const EMAIL = "admin@arranger.example.test";
const DEFAULT = "Synthetic-Pass-2026!";

async function storedHash() {
  const db = getDb();
  const [u] = await db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, EMAIL));
  const [a] = await db
    .select({ password: authAccount.password })
    .from(authAccount)
    .where(and(eq(authAccount.userId, u!.id), eq(authAccount.providerId, "credential")));
  return a!.password!;
}

describe("synthetic seed", () => {
  afterAll(async () => {
    await seedSynthetic(DEFAULT);
  });

  it("re-seeding applies a changed SEED_PASSWORD to existing synthetic users and clears lockout", async () => {
    const db = getDb();
    await db.update(authUser).set({ failedSignInCount: 5, lockedUntil: new Date(Date.now() + 600_000) }).where(eq(authUser.email, EMAIL));
    await seedSynthetic("A-new-demo-password-42");
    const ctx = await getAuth().$context;
    expect(await ctx.password.verify({ hash: await storedHash(), password: "A-new-demo-password-42" })).toBe(true);
    expect(await ctx.password.verify({ hash: await storedHash(), password: DEFAULT })).toBe(false);
    const [u] = await db.select().from(authUser).where(eq(authUser.email, EMAIL));
    expect(u!.failedSignInCount).toBe(0);
    expect(u!.lockedUntil).toBeNull();
  });
});

describe("demo password fallback", () => {
  const local = { APP_ENV: "local", DATABASE_URL: "postgres://postgres:postgres@localhost:5432/msme" };
  it("is used only for an explicitly local or test environment on this machine", () => {
    expect(localDemoPassword(local)).toBe(DEFAULT);
    expect(localDemoPassword({ ...local, APP_ENV: "test", DATABASE_URL: "postgres://u:p@127.0.0.1/msme" })).toBe(DEFAULT);
  });
  it("is never used when APP_ENV is unset, production is signalled, or the database is hosted", () => {
    expect(localDemoPassword({ DATABASE_URL: local.DATABASE_URL })).toBeUndefined();
    expect(localDemoPassword({ ...local, APP_ENV: "production-poc" })).toBeUndefined();
    expect(localDemoPassword({ ...local, NODE_ENV: "production" })).toBeUndefined();
    expect(localDemoPassword({ ...local, DATABASE_URL: "postgres://u:p@ep-cool-name.us-east-1.aws.neon.tech/neondb?sslmode=require" })).toBeUndefined();
    expect(localDemoPassword({ ...local, DATABASE_URL: "not a url" })).toBeUndefined();
  });
});
