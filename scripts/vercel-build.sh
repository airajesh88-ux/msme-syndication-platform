#!/usr/bin/env sh
# Vercel build: apply migrations and reference data, then build the app.
# Synthetic demo users are seeded only when SEED_PASSWORD is set (PoC, synthetic data only).
set -e
cd "$(dirname "$0")/.."
if [ -n "$DATABASE_URL" ] && [ "${VERCEL_ENV:-production}" = "production" ]; then
  pnpm --filter @msme/db migrate
  if [ -n "$SEED_PASSWORD" ]; then pnpm --filter @msme/auth seed; else SEED_REFERENCE_ONLY=1 pnpm --filter @msme/auth seed; fi
fi
pnpm --filter @msme/web build
