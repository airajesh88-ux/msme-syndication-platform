# Open questions and proof-of-concept defaults

SPEC section 14 lists six decisions needed before a real launch. None blocks M0 to M2. The proof of concept uses these defaults until each is decided.

| # | Decision | PoC default used | Blocks |
|---|---|---|---|
| 1 | Legal opinion: arranger or Lending Service Provider | Build assumes arranger; no lending flows yet | M4 onward (borrower-facing disclosures) |
| 2 | Account Aggregator route | Mock adapter only | M7, M14 |
| 3 | Postgres with an India region, or synthetic data only | Synthetic data only; any Postgres (Neon via Vercel Marketplace suggested) | Real data |
| 4 | Staff identity provider: Google Workspace or Microsoft Entra | Email, password and a required second factor; OIDC single sign-on is built and switches on when STAFF_OIDC_* variables are set | Nothing |
| 5 | Vendor shortlist (KYC, bureau, GST, bank statements, e-sign, penny-drop, messaging) | Mock adapters; emails and texts go to a synthetic outbox | M5 to M11 live adapters |
| 6 | Record retention periods | Not enforced yet (admin screen in a later milestone) | Data retention screen |

## Deviations from the spec, with reasons
- **Organisations and roles live in the platform's own tables, not Better Auth's organization plugin.** The plugin lets organisation admins add members directly, which would bypass maker and checker on privileged roles. See docs/adr/0001-identity-and-roles.md.
- **Better Auth admin plugin not used.** It includes impersonation, which the spec forbids. Admin functions (deactivate, force sign-out, reset second factor) are implemented in `packages/core/src/admin/users.ts` with step-up and audit.
- **Scheduled jobs use Vercel Cron for now** (the nightly audit chain check). Inngest needs an account; the job functions are written so Inngest can trigger them unchanged in M3.
- **Sentry and OpenTelemetry are optional** until accounts exist; errors go to structured JSON logs.
- **Mobile one-time codes** need a DLT-registered SMS provider, so borrowers use email codes in the PoC. Mobile numbers will be stored encrypted (FieldCrypto is in place).
- **Upstash Redis not used yet.** Rate limits use Better Auth's database storage, so no extra account is needed for the PoC.

## Hosting region (23 Dec 2026)
The Neon database was created in Washington, D.C. (iad1), so the app's functions now run in iad1 as
well. With the app in Mumbai and the database in Washington, every database call crossed the world
and a page took seconds. Before any real borrower or lender data, move both the database and the
functions to an India region together (decision 3).
