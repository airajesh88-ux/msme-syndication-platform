import { createHmac } from "node:crypto";
import { FieldCrypto, LocalKmsAdapter, OutboxEmailAdapter, OutboxMessagingAdapter, createLogger, type EmailAdapter, type MessagingAdapter } from "@msme/adapters";
import { devOutbox, SYSTEM_CONTEXT, withTenant } from "@msme/db";

/** Adapter registry. The app may replace these at start-up (live vendors behind flags). */
const outboxSink = async (row: { channel: "email" | "sms"; recipient: string; subject?: string; body: string }) => {
  await withTenant(SYSTEM_CONTEXT, (tx) => tx.insert(devOutbox).values({ ...row, subject: row.subject ?? null }));
};

let email: EmailAdapter = new OutboxEmailAdapter(outboxSink);
let sms: MessagingAdapter = new OutboxMessagingAdapter(outboxSink);
let fieldCrypto: FieldCrypto | null = null;

export const logger = createLogger({ service: "msme" });

export function setAdapters(a: { email?: EmailAdapter; sms?: MessagingAdapter }) {
  if (a.email) email = a.email;
  if (a.sms) sms = a.sms;
}
export const getEmail = () => email;
export const getSms = () => sms;

export function getFieldCrypto(): FieldCrypto {
  if (!fieldCrypto) {
    const key = process.env.FIELD_ENCRYPTION_KEY;
    if (!key) throw new Error("FIELD_ENCRYPTION_KEY is required");
    const hashKey = process.env.FIELD_HASH_KEY ?? createHmac("sha256", key).update("field-lookup-hash").digest("hex");
    fieldCrypto = new FieldCrypto(new LocalKmsAdapter(key), hashKey);
  }
  return fieldCrypto;
}
