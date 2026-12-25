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
  it("needs the key and sender address when an email provider is named", () => {
    expect(() => loadEnv({ ...base, EMAIL_PROVIDER: "brevo" })).toThrow(/EMAIL_API_KEY and EMAIL_FROM/);
    expect(loadEnv({ ...base, EMAIL_PROVIDER: "brevo", EMAIL_API_KEY: "k".repeat(20), EMAIL_FROM: "hello@realco.in" }).EMAIL_PROVIDER).toBe("brevo");
    expect(() => loadEnv({ ...base, OWNER_EMAIL: "not-an-email" })).toThrow(/OWNER_EMAIL/);
    expect(() => loadEnv({ ...base, EMAIL_PROVIDER: "smtp", EMAIL_FROM: "me@realco.in" })).toThrow(/SMTP_HOST, SMTP_USER, SMTP_PASSWORD/);
    expect(loadEnv({ ...base, EMAIL_PROVIDER: "smtp", EMAIL_FROM: "me@realco.in", SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "465", SMTP_USER: "me@realco.in", SMTP_PASSWORD: "p".repeat(16) }).SMTP_PORT).toBe(465);
    expect(() => loadEnv({ ...base, SMTP_PORT: "25" })).toThrow(/465 or 587/);
  });
});
