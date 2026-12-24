import { sql } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { getFieldCrypto } from "../adapters";

/** Every envelope-encrypted column. A new encrypted column must be added here. */
export const ENCRYPTED_COLUMNS = [
  { table: "auth_user", column: "phone_enc" },
  { table: "borrower_profiles", column: "pan_enc" },
  { table: "persons", column: "pan_enc" },
  { table: "leads", column: "contact_phone_enc" },
  { table: "lenders", column: "pan_enc" },
  { table: "lender_signatories", column: "pan_enc" },
  { table: "bank_accounts", column: "account_enc" },
] as const;

/**
 * Moves every encrypted value to the current key (FIELD_ENCRYPTION_KEY with FIELD_ENCRYPTION_KEY_ID),
 * reading old values with the keys in FIELD_ENCRYPTION_PREVIOUS_KEYS. Only the wrapped data key
 * changes, so the values themselves are never decrypted to text. Each table is one transaction.
 */
export async function rotateFieldKey(opts: { dryRun?: boolean } = {}) {
  const crypto = getFieldCrypto();
  const current = crypto.currentKeyId;
  const prefix = `v1.${current}.%`;
  const counts: Record<string, { pending: number; rewrapped: number }> = {};
  for (const { table, column } of ENCRYPTED_COLUMNS) {
    const key = `${table}.${column}`;
    counts[key] = await withTenant(SYSTEM_CONTEXT, async (tx) => {
      const rows = (await tx.execute(sql`select id::text as id, ${sql.identifier(column)} as v from ${sql.identifier(table)} where ${sql.identifier(column)} is not null and ${sql.identifier(column)} not like ${prefix} for update`)).rows as { id: string; v: string }[];
      if (opts.dryRun) return { pending: rows.length, rewrapped: 0 };
      for (const r of rows) {
        const next = await crypto.rewrap(r.v);
        await tx.execute(sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${next} where id::text = ${r.id}`);
      }
      return { pending: rows.length, rewrapped: rows.length };
    });
  }
  if (!opts.dryRun) {
    await withTenant(SYSTEM_CONTEXT, (tx) => writeAudit(tx, { userId: null, orgId: null }, { action: "security.field_key_rotated", entityType: "system", entityId: null, after: { currentKeyId: current, counts } }));
  }
  return { currentKeyId: current, counts };
}
