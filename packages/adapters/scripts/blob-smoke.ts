/** Build-time check of the private Blob store; prints the result and never fails the build. */
import { blobSmokeTest } from "../src/blob";

blobSmokeTest().then(
  () => console.log(JSON.stringify({ level: "info", msg: "blob store smoke test passed" })),
  (e: unknown) => console.log(JSON.stringify({ level: "warn", msg: "blob store smoke test failed; uploads will fall back to Postgres", error: e instanceof Error ? e.message : String(e) })),
);
