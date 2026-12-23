# Build progress

| Milestone | Status | Notes |
|---|---|---|
| M0 Foundations | Done | Monorepo, strict TypeScript, env checks, Drizzle migrations, RLS on tenant tables, Docker image, docker-compose, GitHub Actions, structured logs, synthetic seed |
| M1 Identity, sign-in and audit | Done | Invite-only accounts, password (12+, breach check), authenticator app, backup codes, passkeys, borrower email codes, staff OIDC (configurable), lockout 5 attempts / 15 min, rate limits, idle and absolute timeouts per user group, session list and revoke, step-up (10 min), hash-chained audit log with nightly verification, CSP with nonces, HSTS, frame-ancestors none, Origin checks |
| M2 Authorisation and admin console | Done | 21 roles, 56 permissions, policy engine, 7 SoD rules, maker and checker, admin screens: overview, users, organisations, invitations, approvals, roles matrix, configuration (versions, diff, effective dates), feature flags, audit log (search, verify, export), security, system health |
| M3 onward | Not started | |

## Hosting (PoC)
- Vercel project `msme-syndication-platform` (Hobby), production at https://msme-syndication-platform.vercel.app, Git deploys from `main`.
- Database: Neon Postgres through the Vercel integration (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`).
- Production builds run migrations and the seed (`scripts/vercel-build.sh`) over the unpooled connection.
- Secrets set by the owner in Vercel: `BETTER_AUTH_SECRET`, `FIELD_ENCRYPTION_KEY`, `SEED_PASSWORD`. `SEED_PASSWORD` must be 12 to 128 characters and is re-applied to the synthetic users on every production deploy. `CRON_SECRET` is optional; without it the nightly audit-chain check is refused.

## Tests (local run, 23 Dec 2026)
- 56 permission matrix and SoD unit tests (every role × every permission; each SoD rule passes and blocks)
- 40 database integration tests: RLS cross-tenant read and write blocked, audit chain tamper and deletion detected, maker and checker, step-up, role matrix, config versioning, flags, sign-in flows (TOTP, lockout, deactivation, email codes, invitations, session rules)
- 8 adapter and config tests
- Playwright end-to-end specs in `apps/web/e2e` run in CI (no browser available in the build sandbox)
