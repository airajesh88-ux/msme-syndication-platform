/**
 * Build-time check that the app can write to and read back from its private Blob store.
 * Prints the result into the build log; the build carries on either way, because uploads fall
 * back to Postgres if the store is unreachable.
 */
import { randomUUID } from "node:crypto";
import { del, get, put } from "@vercel/blob";

async function main() {
  const key = `health/build-smoke-${randomUUID()}.txt`;
  const text = `smoke ${new Date().toISOString()}`;
  await put(key, text, { access: "private", contentType: "text/plain", addRandomSuffix: false });
  const r = await get(key, { access: "private", useCache: false });
  const back = r && r.statusCode === 200 && r.stream ? await new Response(r.stream).text() : null;
  await del(key).catch(() => undefined);
  if (back !== text) throw new Error("read-back did not match");
  console.log(JSON.stringify({ level: "info", msg: "blob store smoke test passed" }));
}
main().catch((e) => {
  console.log(JSON.stringify({ level: "warn", msg: "blob store smoke test failed; uploads will fall back to Postgres", error: e instanceof Error ? e.message : String(e) }));
});
