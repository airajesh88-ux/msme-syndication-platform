/**
 * Field encryption key rotation (runbook: docs/runbooks/key-rotation.md).
 *   FIELD_HASH_KEY=<unchanged> FIELD_ENCRYPTION_KEY=<new> FIELD_ENCRYPTION_KEY_ID=local-v2 \
 *   FIELD_ENCRYPTION_PREVIOUS_KEYS="local-v1=<old>" tsx scripts/rotate-field-key.ts [--dry-run]
 */
import { closeDb } from "@msme/db";
import { rotateFieldKey } from "@msme/core";

rotateFieldKey({ dryRun: process.argv.includes("--dry-run") })
  .then((r) => console.log(JSON.stringify({ level: "info", msg: process.argv.includes("--dry-run") ? "rotation dry run" : "field key rotated", ...r })))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
