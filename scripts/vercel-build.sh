#!/usr/bin/env sh
# Vercel build: apply migrations and reference data, then build the app.
# Synthetic demo users are seeded only when SEED_PASSWORD is set (PoC, synthetic data only).
set -e
cd "$(dirname "$0")/.."

seed() {
  if [ -n "$SEED_PASSWORD" ]; then
    DATABASE_URL="$MIGRATE_URL" pnpm --filter @msme/auth seed
  else
    DATABASE_URL="$MIGRATE_URL" SEED_REFERENCE_ONLY=1 pnpm --filter @msme/auth seed
  fi
}

# Migrations and seeding use the direct (unpooled) connection when the Neon integration provides one,
# because schema changes and role grants should not go through the transaction pooler.
MIGRATE_URL="${DATABASE_URL_UNPOOLED:-$DATABASE_URL}"
ENVIRONMENT="${VERCEL_ENV:-production}"

if [ "$ENVIRONMENT" = "production" ]; then
  # Same settings check the app runs at start-up, so a bad value stops the build, not the live site.
  pnpm exec tsx packages/config/scripts/check-env.ts
  # Fail the build, not the live app: a failed build leaves the previous deployment serving.
  if [ -z "$CRON_SECRET" ] || [ "$(printf %s "$CRON_SECRET" | wc -c)" -lt 16 ]; then
    echo "Build stopped: production needs CRON_SECRET of at least 16 characters so the daily jobs can run." >&2
    exit 1
  fi
  if [ "$(printf %s "$CRON_SECRET" | wc -c)" -lt 32 ]; then
    echo "Warning: CRON_SECRET is shorter than 32 characters. A longer random value is recommended; change it in Vercel and redeploy." >&2
  fi
  if [ -z "$BLOB_STORE_ID" ] && [ -z "$BLOB_READ_WRITE_TOKEN" ]; then
    echo "Build stopped: production keeps files in a private Vercel Blob store; connect one to the project." >&2
    exit 1
  fi
  if [ -n "$DATABASE_URL" ]; then
    DATABASE_URL="$MIGRATE_URL" pnpm --filter @msme/db migrate
    DATABASE_URL="$MIGRATE_URL" pnpm --filter @msme/db env-marker record-production
    seed
  fi
  pnpm --silent --filter @msme/adapters blob-smoke || true
elif [ "$ENVIRONMENT" = "preview" ] && [ -n "$DATABASE_URL" ]; then
  # Staging and other previews: only on their own Neon branch, never on the production database.
  if [ -z "$BETTER_AUTH_SECRET" ] || [ -z "$FIELD_ENCRYPTION_KEY" ]; then
    echo "Preview database step skipped: add Preview values for BETTER_AUTH_SECRET and FIELD_ENCRYPTION_KEY."
  elif DATABASE_URL="$MIGRATE_URL" pnpm --silent --filter @msme/db env-marker prepare-preview; then
    DATABASE_URL="$MIGRATE_URL" pnpm --filter @msme/db migrate
    seed
  else
    echo "Preview database step skipped (see the reason above)."
  fi
fi
pnpm --filter @msme/web build
