# Instructions for Claude when building (from docs/SPEC.md section 13)

1. Read `docs/SPEC.md` before starting any milestone. Work one milestone at a time, in order. Progress is in `docs/PROGRESS.md`.
2. Never use real personal or financial data. Use the synthetic seed only.
3. Every server action or route handler must call `authz.require` (via `act()` in `packages/core/src/context.ts`), validate input with Zod, and write an audit event for any change.
4. Never call Vercel-specific APIs from `packages/core`; use adapters (`packages/adapters`).
5. Money is integer paise. Never use floating point for money or rates.
6. Every new table: `org_id` (if tenant-scoped), audit columns, RLS policy, migration, and tests.
7. Every sensitive action: step-up MFA guard, SoD check, and, where listed, maker and checker (`registerChangeType`).
8. Write tests first for calculations using golden cases in `packages/core/test/golden`.
9. Do not weaken a control to make a test pass. If a control blocks a flow, raise it in the pull request description.
10. No secrets in code or logs. No PAN, account number or phone number in logs or AI prompts.
11. Each pull request: what changed, which milestone acceptance criteria it meets, migrations included, screenshots for UI.
12. When a requirement is unclear, add a question to `docs/OPEN_QUESTIONS.md` and pick the safer option.

## Commands
- `pnpm install`, then `cp apps/web/.env.example apps/web/.env.local` and fill it in.
- `docker compose -f infra/docker-compose.yml up -d` (Postgres, Redis, mail catcher).
- `pnpm db:migrate && pnpm db:seed`, then `pnpm dev`.
- Tests: `pnpm -r run test` (needs Postgres; `TEST_DATABASE_URL`), `pnpm test:e2e` (Playwright).

## Where things live
- Permissions, roles, SoD: `packages/authz` (catalogue in `catalog.ts`, rules in `sod.ts`, engine in `engine.ts`).
- Audit log (hash chain in SQL): `packages/db/migrations/0002_audit_chain.sql`, `packages/audit`.
- Row-level security: `packages/db/migrations/0001_rls_grants.sql`; business code uses `withTenant()`.
- Sign-in: `packages/auth` (Better Auth config, lockout, invitations, step-up); session guard `apps/web/lib/session.ts`.
- Admin services: `packages/core/src/admin`; screens `apps/web/app/admin`.
