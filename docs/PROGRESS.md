# Build progress

| Milestone | Status | Notes |
|---|---|---|
| M0 Foundations | Done | Monorepo, strict TypeScript, env checks, Drizzle migrations, RLS on tenant tables, Docker image, docker-compose, GitHub Actions, structured logs, synthetic seed |
| M1 Identity, sign-in and audit | Done | Invite-only accounts, password (12+, breach check), authenticator app, backup codes, passkeys, borrower email codes, staff OIDC (configurable), lockout 5 attempts / 15 min, rate limits, idle and absolute timeouts per user group, session list and revoke, step-up (10 min), hash-chained audit log with nightly verification, CSP with nonces, HSTS, frame-ancestors none, Origin checks |
| M2 Authorisation and admin console | Done | 21 roles, 56 permissions, policy engine, 7 SoD rules, maker and checker, admin screens: overview, users, organisations, invitations, approvals, roles matrix, configuration (versions, diff, effective dates), feature flags, audit log (search, verify, export), security, system health |
| M3 Workflow, tasks and controls hub | Done | Deal state machine: 17 stages and 3 exits, 37 allowed moves, each with its permission; forward moves wait for the stage's required tasks unless the credit head overrides with a reason (counted as a KRI). Stage tasks and deadlines come from configuration. Task inbox for staff, borrowers, lenders and agencies (take, hand back, mark done; RLS keeps each organisation to its own tasks). Deadline check: a first miss escalates to the manager role, a second raises an exception. Controls hub: 15-control register (automated runs recorded by the jobs, manual tests with evidence), exceptions with ageing, owner, daily escalation and no self-clear, 8 KRIs with amber and red levels from configuration. Three synthetic sample deals |
| M4 CRM and referral partners | Done | Leads (direct or referred), calls, meetings and notes (private notes seen only by their author), contact phone encrypted. Qualification checklist from credit policy (amount range, eligible sectors, required questions) in configuration; a qualified lead converts into a deal for an existing or new synthetic borrower and lands at "Qualified". Referral partners: partner code, fee, referral agreement accepted in the portal (mock e-sign), referrals only once accepted, pause and resume. Partner portal shows only the partner's own referrals and their status. Mandate letters generated from the deal and the approved fee schedule, versioned, signed by the borrower's admin with step-up (mock e-sign: name, time, address and SHA-256 recorded; tampered text refused); a deal cannot reach "Mandated" without one |
| M5 onward | Not started | |

## Hosting (PoC)
- Vercel project `msme-syndication-platform` (Hobby), production at https://msme-syndication-platform.vercel.app, Git deploys from `main`.
- Database: Neon Postgres through the Vercel integration (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`).
- Production builds run migrations and the seed (`scripts/vercel-build.sh`) over the unpooled connection.
- Secrets set by the owner in Vercel: `BETTER_AUTH_SECRET`, `FIELD_ENCRYPTION_KEY`, `SEED_PASSWORD`. `SEED_PASSWORD` must be 12 to 128 characters and is re-applied to the synthetic users on every production deploy. `CRON_SECRET` is optional; without it the daily cron call (audit chain check, deadline check, exception ageing, KRI reading) is refused. The deadline check also runs when someone opens Deals or Tasks, at most every 15 minutes.

## Tests (local run, 23 Dec 2026)
- 56 permission matrix and SoD unit tests (every role × every permission; each SoD rule passes and blocks)
- 40 database integration tests: RLS cross-tenant read and write blocked, audit chain tamper and deletion detected, maker and checker, step-up, role matrix, config versioning, flags, sign-in flows (TOTP, lockout, deactivation, email codes, invitations, session rules)
- 8 adapter and config tests
- Playwright end-to-end specs in `apps/web/e2e` run in CI (no browser available in the build sandbox)
