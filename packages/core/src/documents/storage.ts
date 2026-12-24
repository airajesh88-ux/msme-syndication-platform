import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { StorageAdapter } from "@msme/adapters";
import { fileBlobs, SYSTEM_CONTEXT, withTenant } from "@msme/db";

/**
 * PoC storage: file bytes in Postgres, write-once (no update grant, and a trigger refuses updates).
 * Vercel Blob, S3 with Object Lock or Azure immutable blobs replace it behind the same interface.
 * Callers check permissions before reading; this layer only stores and fetches.
 */
export class DatabaseStorageAdapter implements StorageAdapter {
  readonly name = "postgres";
  async put(key: string, body: Uint8Array, opts: { contentType?: string; writeOnce?: boolean } = {}) {
    const sha256 = createHash("sha256").update(body).digest("hex");
    await withTenant(SYSTEM_CONTEXT, (tx) =>
      tx.insert(fileBlobs).values({ key, bytes: Buffer.from(body), contentType: opts.contentType ?? "application/octet-stream", sha256, writeOnce: opts.writeOnce ?? true }),
    );
    return { key, sha256 };
  }
  async get(key: string) {
    const [row] = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select({ bytes: fileBlobs.bytes, sha256: fileBlobs.sha256 }).from(fileBlobs).where(eq(fileBlobs.key, key)));
    if (!row) throw new Error("File not found");
    const bytes = new Uint8Array(row.bytes);
    // Integrity on every read: the stored fingerprint must still match the bytes.
    if (createHash("sha256").update(bytes).digest("hex") !== row.sha256) throw new Error("Stored file failed its integrity check");
    return bytes;
  }
}

let storage: StorageAdapter = new DatabaseStorageAdapter();
export const getStorage = () => storage;
export function setStorage(s: StorageAdapter) {
  storage = s;
}
