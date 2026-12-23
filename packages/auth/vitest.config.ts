import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5432/msme_test",
      BETTER_AUTH_SECRET: "test-secret-0123456789-0123456789-abcdef",
      BETTER_AUTH_URL: "http://localhost:3000",
      FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
      FIELD_HASH_KEY: "test-hash-key-0123456789-0123456789",
      APP_ENV: "test",
      RATE_LIMIT_ENABLED: "false",
      LOG_LEVEL: "error",
    },
  },
});
