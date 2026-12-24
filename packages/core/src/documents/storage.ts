import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { StorageAdapter } from "@msme/adapters";
import { fileBlobs, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { getErrorReporter } from "../adapters";

/**
 * Document bytes. Callers check permissions before reading; this layer only stores and fetches.
 * Every file keeps a row in file_blobs with its SHA-256, so integrity is checked on every read
 * wherever the bytes live, and the row is write-once (no update grant, and a trigger refuses updates).
 */
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function metaRow(key: string) {
  const [row] = await withTenant(SYSTEM_CONTEXT, (tx) => tx.select().from(fileBlobs).where(eq(fileBlobs.key, key)));
  if (!row) throw new Error("File not found");
  return row;
}

function checked(bytes: Uint8Array, expected: string) {
  // Integrity on every read: the stored fingerprint must still match the bytes.
  if (sha(bytes) !== expected) throw new Error("Stored file failed its integrity check");
  return bytes;
}

/** Bytes in Postgres: the PoC default, and still how files uploaded before object storage are read. */
export class DatabaseStorageAdapter implements StorageAdapter {
  readonly name = "postgres";
  async put(key: string, body: Uint8Array, opts: { contentType?: string; writeOnce?: boolean } = {}) {
    const sha256 = sha(body);
    await withTenant(SYSTEM_CONTEXT, (tx) =>
      tx.insert(fileBlobs).values({ key, bytes: Buffer.from(body), backend: "postgres", sizeBytes: body.byteLength, contentType: opts.contentType ?? "application/octet-stream", sha256, writeOnce: opts.writeOnce ?? true }),
    );
    return { key, sha256 };
  }
  async get(key: string) {
    const row = await metaRow(key);
    if (!row.bytes) throw new Error("File not found");
    return checked(new Uint8Array(row.bytes), row.sha256);
  }
}

/** The part of the @vercel/blob SDK this adapter uses; injected in tests. */
export interface BlobClient {
  put(pathname: string, body: Buffer, opts: { access: "private"; contentType: string; addRandomSuffix: false; allowOverwrite: false }): Promise<unknown>;
  get(pathname: string, opts: { access: "private"; useCache: false }): Promise<{ statusCode: number; stream: ReadableStream<Uint8Array> | null } | null>;
}

async function readAll(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Bytes in a private Vercel Blob store (role review TECH-4). A private store needs the app's own
 * credentials to read anything, so a leaked file address opens nothing. Blobs are never overwritten.
 * Files uploaded before the switch stay in Postgres and are still read from there.
 */
export class VercelBlobStorageAdapter implements StorageAdapter {
  readonly name = "vercel-blob";
  private client: Promise<BlobClient>;
  private db = new DatabaseStorageAdapter();
  constructor(client?: BlobClient) {
    this.client = client ? Promise.resolve(client) : import("@vercel/blob").then((m) => ({ put: m.put, get: m.get }) as unknown as BlobClient);
  }
  async put(key: string, body: Uint8Array, opts: { contentType?: string; writeOnce?: boolean } = {}) {
    const sha256 = sha(body);
    const contentType = opts.contentType ?? "application/octet-stream";
    try {
      await (await this.client).put(key, Buffer.from(body), { access: "private", contentType, addRandomSuffix: false, allowOverwrite: false });
    } catch (err) {
      // A store outage must not lose the upload: keep it in Postgres, and report the failure.
      getErrorReporter().capture(err, { where: "blob.put" });
      return this.db.put(key, body, opts);
    }
    await withTenant(SYSTEM_CONTEXT, (tx) =>
      tx.insert(fileBlobs).values({ key, bytes: null, backend: "vercel-blob", sizeBytes: body.byteLength, contentType, sha256, writeOnce: opts.writeOnce ?? true }),
    );
    return { key, sha256 };
  }
  async get(key: string) {
    const row = await metaRow(key);
    if (row.backend === "postgres") return this.db.get(key);
    const r = await (await this.client).get(key, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) throw new Error("File not found");
    return checked(await readAll(r.stream), row.sha256);
  }
}

/** Blob whenever a store is connected (BLOB_STORE_ID or BLOB_READ_WRITE_TOKEN), unless STORAGE_DRIVER=postgres. */
export function defaultStorage(env: Record<string, string | undefined> = process.env): StorageAdapter {
  if (env.STORAGE_DRIVER === "postgres") return new DatabaseStorageAdapter();
  if (env.STORAGE_DRIVER === "vercel-blob" || env.BLOB_STORE_ID || env.BLOB_READ_WRITE_TOKEN) return new VercelBlobStorageAdapter();
  return new DatabaseStorageAdapter();
}

let storage: StorageAdapter | null = null;
export const getStorage = () => (storage ??= defaultStorage());
export function setStorage(s: StorageAdapter) {
  storage = s;
}
