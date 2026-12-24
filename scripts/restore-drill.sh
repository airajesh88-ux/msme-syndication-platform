#!/usr/bin/env bash
# Backup and restore drill (runbook: docs/runbooks/restore.md).
# Takes a logical backup of SOURCE_URL, restores it into TARGET_URL (an empty database), then checks
# row counts on every table and the audit hash chain on the restored copy, and reports the time taken.
#   SOURCE_URL=postgres://... TARGET_URL=postgres://... scripts/restore-drill.sh
#   PG_BIN=/usr/lib/postgresql/16/bin picks client tools matching the server's major version.
set -euo pipefail
PG_DUMP="${PG_BIN:+$PG_BIN/}pg_dump"; PG_RESTORE="${PG_BIN:+$PG_BIN/}pg_restore"
: "${SOURCE_URL:?set SOURCE_URL}"; : "${TARGET_URL:?set TARGET_URL}"
[ "$SOURCE_URL" != "$TARGET_URL" ] || { echo "SOURCE_URL and TARGET_URL must differ"; exit 1; }
existing=$(psql "$TARGET_URL" -tAc "select count(*) from pg_tables where schemaname = 'public'")
[ "$existing" = "0" ] || { echo "TARGET_URL already has tables; restore only into an empty database"; exit 1; }
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
start=$(date +%s)
"$PG_DUMP" --format=custom --no-owner --file="$dir/backup.dump" "$SOURCE_URL"
dumped=$(date +%s)
sha256sum "$dir/backup.dump" | cut -d' ' -f1 > "$dir/backup.sha256"
"$PG_RESTORE" --no-owner --exit-on-error --dbname="$TARGET_URL" "$dir/backup.dump"
restored=$(date +%s)
SOURCE_URL="$SOURCE_URL" TARGET_URL="$TARGET_URL" pnpm --silent --filter @msme/auth exec tsx scripts/restore-verify.ts
end=$(date +%s)
echo "{\"msg\":\"drill timings\",\"backup_seconds\":$((dumped-start)),\"restore_seconds\":$((restored-dumped)),\"verify_seconds\":$((end-restored)),\"total_seconds\":$((end-start)),\"backup_sha256\":\"$(cat "$dir/backup.sha256")\",\"backup_bytes\":$(stat -c %s "$dir/backup.dump")}"
