#!/usr/bin/env sh
# Vercel build: apply migrations and reference data, then build the app.
# Synthetic demo users are seeded only when SEED_PASSWORD is set (PoC, synthetic data only).
set -e
cd "$(dirname "$0")/.."
# Migrations and seeding use the direct (unpooled) connection when the Neon integration provides one,
# because schema changes and role grants should not go through the transaction pooler.
if [ -n "$DATABASE_URL" ] && [ "${VERCEL_ENV:-production}" = "production" ]; then
  MIGRATE_URL="${DATABASE_URL_UNPOOLED:-$DATABASE_URL}"
  DATABASE_URL="$MIGRATE_URL" pnpm --filter @msme/db migrate
  if [ -n "$SEED_PASSWORD" ]; then
    DATABASE_URL="$MIGRATE_URL" pnpm --filter @msme/auth seed
  else
    DATABASE_URL="$MIGRATE_URL" SEED_REFERENCE_ONLY=1 pnpm --filter @msme/auth seed
  fi
fi
pnpm --filter @msme/web build
