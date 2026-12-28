import { createHmac } from "node:crypto";
import { FieldCrypto, HttpEmailAdapter, SmtpEmailAdapter, LocalKmsAdapter, OutboxEmailAdapter, OutboxMessagingAdapter, RoutingEmailAdapter, createLogger, logErrorReporter, sentryReporter, type EmailAdapter, type ErrorReporter, type MessagingAdapter } from "@msme/adapters";
import { devOutbox, SYSTEM_CONTEXT, withTenant } from "@msme/db";

/** Adapter registry. The app may replace these at start-up (live vendors behind flags). */
const outboxSink = async (row: { channel: "email" | "sms"; recipient: string; subject?: string; body: string }) => {
  await withTenant(SYSTEM_CONTEXT, (tx) => tx.insert(devOutbox).values({ ...row, subject: row.subject ?? null }));
};

const outboxEmail: EmailAdapter = new OutboxEmailAdapter(outboxSink);
let email: EmailAdapter | null = null;

/**
 * Real email when EMAIL_PROVIDER is smtp (with SMTP_HOST, SMTP_USER, SMTP_PASSWORD and EMAIL_FROM) or
 * brevo or resend (with EMAIL_API_KEY and EMAIL_FROM); otherwise every
 * message goes to the synthetic outbox (admin console > Outbox), as before.
 */
/**
 * Sends through a real provider and reports every failure to the error reporter (Sentry when set).
 * Some senders run in the background and only log (Better Auth's sign-in codes and password resets),
 * so without this a broken mail login would only show up as people waiting for codes that never come.
 */
class ReportingEmailAdapter implements EmailAdapter {
  readonly name: string;
  constructor(private inner: EmailAdapter) {
    this.name = inner.name;
  }
  async send(msg: Parameters<EmailAdapter["send"]>[0]) {
    try {
      await this.inner.send(msg);
    } catch (err) {
      const r = getErrorReporter();
      r.capture(err, { where: "email", provider: this.inner.name });
      await r.flush?.();
      throw err;
    }
  }
}

function emailFromEnv(): EmailAdapter {
  const provider = process.env.EMAIL_PROVIDER;
  const apiKey = process.env.EMAIL_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (provider === "smtp" && from && process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASSWORD) {
    const smtp = new SmtpEmailAdapter({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 465),
      user: process.env.SMTP_USER,
      password: process.env.SMTP_PASSWORD,
      from,
      fromName: process.env.EMAIL_FROM_NAME,
    });
    return new RoutingEmailAdapter(new ReportingEmailAdapter(smtp), outboxEmail);
  }
  if ((provider === "brevo" || provider === "resend") && apiKey && from) {
    return new RoutingEmailAdapter(new ReportingEmailAdapter(new HttpEmailAdapter({ provider, apiKey, from, fromName: process.env.EMAIL_FROM_NAME })), outboxEmail);
  }
  return outboxEmail;
}

/** True when messages to real addresses leave the system (used to word screens honestly). */
export function emailIsLive(): boolean {
  return getEmail().name !== "outbox";
}
let sms: MessagingAdapter = new OutboxMessagingAdapter(outboxSink);
let fieldCrypto: FieldCrypto | null = null;

export const logger = createLogger({ service: "msme" });

let reporter: (ErrorReporter & { flush?: () => Promise<void> }) | null = null;
/** Sentry when SENTRY_DSN is set (role review TECH-5), otherwise the structured log. */
export function getErrorReporter(): ErrorReporter & { flush?: () => Promise<void> } {
  if (!reporter) {
    const dsn = process.env.SENTRY_DSN;
    reporter = dsn
      ? sentryReporter(dsn, { environment: process.env.APP_ENV, release: process.env.VERCEL_GIT_COMMIT_SHA, logger })
      : logErrorReporter(logger);
  }
  return reporter;
}
export function resetErrorReporter() {
  reporter = null;
}

export function setAdapters(a: { email?: EmailAdapter; sms?: MessagingAdapter }) {
  if (a.email) email = a.email;
  if (a.sms) sms = a.sms;
}
export const getEmail = (): EmailAdapter => (email ??= emailFromEnv());
/** For tests: forget the chosen adapter so the environment is read again. */
export function resetEmailAdapter() {
  email = null;
}
export const getSms = () => sms;

/** For tests and the rotation script: forget the cached keys so the environment is read again. */
export function resetFieldCrypto() {
  fieldCrypto = null;
}

export function getFieldCrypto(): FieldCrypto {
  if (!fieldCrypto) {
    const key = process.env.FIELD_ENCRYPTION_KEY;
    if (!key) throw new Error("FIELD_ENCRYPTION_KEY is required");
    const hashKey = process.env.FIELD_HASH_KEY ?? createHmac("sha256", key).update("field-lookup-hash").digest("hex");
    // During a key rotation: FIELD_ENCRYPTION_KEY_ID names the new key, and FIELD_ENCRYPTION_PREVIOUS_KEYS
    // lists the old ones as "id=secret" pairs separated by spaces, kept until every value is re-wrapped.
    const previous = (process.env.FIELD_ENCRYPTION_PREVIOUS_KEYS ?? "").split(/\s+/).filter(Boolean).map((pair) => {
      const at = pair.indexOf("=");
      if (at < 1) throw new Error("FIELD_ENCRYPTION_PREVIOUS_KEYS entries look like id=secret");
      return new LocalKmsAdapter(pair.slice(at + 1), pair.slice(0, at));
    });
    if (previous.length && !process.env.FIELD_HASH_KEY) throw new Error("Set FIELD_HASH_KEY before rotating FIELD_ENCRYPTION_KEY, or lookups by PAN and account number stop matching");
    fieldCrypto = new FieldCrypto(new LocalKmsAdapter(key, process.env.FIELD_ENCRYPTION_KEY_ID ?? "local-v1"), hashKey, previous);
  }
  return fieldCrypto;
}
