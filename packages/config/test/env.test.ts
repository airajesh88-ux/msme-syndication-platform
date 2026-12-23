import { describe, expect, it } from "vitest";
import { loadEnv } from "../src";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  BETTER_AUTH_SECRET: "x".repeat(40),
  FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  FIELD_HASH_KEY: "h".repeat(40),
};

describe("loadEnv", () => {
  it("accepts a complete environment", () => {
    expect(loadEnv(base).APP_ENV).toBe("local");
  });
  it("fails fast and names the missing variable", () => {
    const { DATABASE_URL: _omit, ...rest } = base;
    expect(() => loadEnv(rest)).toThrow(/DATABASE_URL/);
  });
  it("rejects a short encryption key", () => {
    expect(() => loadEnv({ ...base, FIELD_ENCRYPTION_KEY: "abc" })).toThrow(/at least 32 characters/);
  });
});
