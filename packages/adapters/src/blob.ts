/**
 * The Vercel Blob SDK lives here, behind the StorageAdapter rule (SPEC 2.1): the rest of the
 * code reaches object storage only through this client.
 */
export interface BlobClient {
  put(pathname: string, body: Buffer, opts: { access: "private"; contentType: string; addRandomSuffix: false; allowOverwrite: false }): Promise<unknown>;
  get(pathname: string, opts: { access: "private"; useCache: false }): Promise<{ statusCode: number; stream: ReadableStream<Uint8Array> | null } | null>;
}

/** The private-store client (OIDC on Vercel, or BLOB_READ_WRITE_TOKEN elsewhere). */
export function vercelBlobClient(): BlobClient {
  const sdk = import("@vercel/blob");
  return {
    put: async (pathname, body, opts) => (await sdk).put(pathname, body, opts),
    get: async (pathname, opts) => (await sdk).get(pathname, opts),
  };
}

/** Writes, reads back and deletes a small file; used by the production build to check the store. */
export async function blobSmokeTest(): Promise<void> {
  const { del, get, put } = await import("@vercel/blob");
  const key = `health/build-smoke-${crypto.randomUUID()}.txt`;
  const text = `smoke ${new Date().toISOString()}`;
  await put(key, text, { access: "private", contentType: "text/plain", addRandomSuffix: false });
  const r = await get(key, { access: "private", useCache: false });
  const back = r && r.statusCode === 200 && r.stream ? await new Response(r.stream).text() : null;
  await del(key).catch(() => undefined);
  if (back !== text) throw new Error("read-back did not match");
}
