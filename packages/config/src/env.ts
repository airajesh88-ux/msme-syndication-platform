import { z } from "zod";

/**
 * Environment schema. Every process (web, jobs, scripts) loads config through
 * loadEnv(), which fails fast with a readable message when something is missing.
 */
const bool = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((v) => v === "true" || v === "1");

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ENV: z.enum(["local", "test", "preview", "staging", "production-poc"]).default("local"),
  DATABASE_URL: z.string().url(),
  /** Role the app switches to inside every transaction, so RLS and grants apply. */
  DB_APP_ROLE: z.string().default("app_rw"),
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  /** Local stand-in for a cloud KMS key (KmsAdapter): 32 bytes in base64, or any random phrase of 32+ characters. */
  FIELD_ENCRYPTION_KEY: z.string().min(32, "FIELD_ENCRYPTION_KEY must be at least 32 characters"),
  /** Key for lookup hashes of sensitive fields; derived from FIELD_ENCRYPTION_KEY when not set. */
  FIELD_HASH_KEY: z.string().min(32).optional(),
  CRON_SECRET: z.string().min(16).optional(),
  /** Shows the synthetic mail and SMS outbox at /dev/outbox?key=... Never on with real data. */
  DEV_OUTBOX_KEY: z.string().min(16).optional(),
  CHECK_BREACHED_PASSWORDS: bool,
  ADMIN_IP_ALLOWLIST_ENFORCED: bool,
  // Staff single sign-on (OIDC). Optional until the identity provider is chosen (SPEC 14.4).
  STAFF_OIDC_PROVIDER_ID: z.string().optional(),
  STAFF_OIDC_DISCOVERY_URL: z.string().url().optional(),
  STAFF_OIDC_CLIENT_ID: z.string().optional(),
  STAFF_OIDC_CLIENT_SECRET: z.string().optional(),
  STAFF_OIDC_ALLOWED_DOMAIN: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
  SENTRY_DSN: z.string().url().optional(),
  /** Object storage for document bytes. A Vercel Blob store connected to the project sets BLOB_STORE_ID (OIDC) or BLOB_READ_WRITE_TOKEN. */
  BLOB_STORE_ID: z.string().min(1).optional(),
  BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  /** "postgres" forces the database store (local and tests); otherwise Blob is used whenever a store is connected. */
  STORAGE_DRIVER: z.enum(["postgres", "vercel-blob"]).optional(),
  /** Real email. Brevo works with one verified sender address; Resend needs a verified domain. Unset = outbox only. */
  EMAIL_PROVIDER: z.enum(["smtp", "brevo", "resend"]).optional(),
  /** SMTP (EMAIL_PROVIDER=smtp). Gmail: smtp.gmail.com, port 465, your address, and a Google app password. */
  SMTP_HOST: z.string().min(3).optional(),
  SMTP_PORT: z.coerce.number().int().refine((p) => p === 465 || p === 587, "SMTP_PORT must be 465 or 587").optional(),
  SMTP_USER: z.string().min(3).optional(),
  SMTP_PASSWORD: z.string().min(8).optional(),
  EMAIL_API_KEY: z.string().min(10).optional(),
  EMAIL_FROM: z.string().email().optional(),
  EMAIL_FROM_NAME: z.string().max(80).optional(),
  /** The owner's own email: on deploy, if they have no admin account yet, they are emailed a one-time set-up link. */
  OWNER_EMAIL: z.string().email().optional(),
  OWNER_NAME: z.string().max(120).optional(),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  if (cached && source === process.env) return cached;
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join("\n")}`);
  }
  if (parsed.data.APP_ENV === "production-poc" && parsed.data.DEV_OUTBOX_KEY && process.env.ALLOW_OUTBOX_IN_POC !== "true") {
    // The outbox is for synthetic data only; refuse it by default in the PoC environment.
    throw new Error("DEV_OUTBOX_KEY is set in production-poc; set ALLOW_OUTBOX_IN_POC=true only while data is synthetic");
  }
  if (parsed.data.EMAIL_PROVIDER === "smtp" && !(parsed.data.SMTP_HOST && parsed.data.SMTP_USER && parsed.data.SMTP_PASSWORD && parsed.data.EMAIL_FROM)) {
    throw new Error("Invalid environment configuration:\n  - EMAIL_PROVIDER is smtp, so SMTP_HOST, SMTP_USER, SMTP_PASSWORD and EMAIL_FROM are needed too");
  }
  if ((parsed.data.EMAIL_PROVIDER === "brevo" || parsed.data.EMAIL_PROVIDER === "resend") && !(parsed.data.EMAIL_API_KEY && parsed.data.EMAIL_FROM)) {
    throw new Error("Invalid environment configuration:\n  - EMAIL_PROVIDER is set, so EMAIL_API_KEY and EMAIL_FROM are needed too");
  }
  if (parsed.data.APP_ENV === "production-poc") {
    // Production must be able to run its daily controls and keep files out of the database (role review COO-1, TECH-4).
    const missing: string[] = [];
    if (!parsed.data.CRON_SECRET) missing.push("  - CRON_SECRET: production needs it so the daily jobs (SLA checks, retention, monitoring) can run");
    if (parsed.data.STORAGE_DRIVER === "postgres" || !(parsed.data.BLOB_STORE_ID || parsed.data.BLOB_READ_WRITE_TOKEN)) {
      missing.push("  - BLOB_STORE_ID or BLOB_READ_WRITE_TOKEN: production keeps files in a private Vercel Blob store, not in the database");
    }
    if (missing.length) throw new Error(`Invalid environment configuration:\n${missing.join("\n")}`);
  }
  if (source === process.env) cached = parsed.data;
  return parsed.data;
}

export function resetEnvCache() {
  cached = undefined;
}
