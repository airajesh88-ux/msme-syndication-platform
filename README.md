# MSME Credit Syndication Platform (proof of concept)

Synthetic data only. Build specification: [docs/SPEC.md](docs/SPEC.md). Progress: [docs/PROGRESS.md](docs/PROGRESS.md). Decisions and defaults: [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

## Run locally
```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local   # fill in secrets (openssl rand -base64 32)
docker compose -f infra/docker-compose.yml up -d postgres
pnpm db:migrate && pnpm db:seed
pnpm dev
```
Synthetic users are listed in `packages/auth/scripts/seed.ts` (for example `admin@arranger.example.test`). Every staff, lender and agency user sets up an authenticator app or passkey at first sign-in.

## Deploy
- Vercel: project root `apps/web` (settings in `apps/web/vercel.json`, functions in Washington, D.C. `iad1`, next to the Neon database; both move to an India region before any real data, see `docs/OPEN_QUESTIONS.md`). Needs a Postgres `DATABASE_URL` and the variables in `.env.example`.
- Containers: `docker build -f infra/Dockerfile .` produces the same app for AWS, Azure or Google Cloud (SPEC section 12).
