# MSME Credit Syndication Platform: Architecture and Technical Build Plan

Version 1.0 · 23 Dec 2026 · Owner: Raj

This document is the build specification for the platform described on the "MSME Syndication in India" page. It is written so that Claude (for example Claude Code) can build the application milestone by milestone. Put this file in the repository at `docs/SPEC.md`, and copy section 13 into the repository's `CLAUDE.md`.

---

## 1. Scope and goals

**What it is.** A web platform for a debt arranger that connects manufacturing SMEs and MSMEs in India with lenders (banks, NBFCs, AIFs, family offices). People own relationships and sales. The platform runs onboarding, data collection, underwriting, credit memos, approvals, lender matching, deal rooms, closing, fee billing, monitoring, controls and reporting.

**Phase coverage.**

| Phase | Hosting | What is built |
|---|---|---|
| PoC and Phase 1 (arranger) | Vercel + managed Postgres | Everything an arranger needs: identity and access, admin, workflow engine, controls hub, CRM, borrower and lender portals, data layer, underwriting, memo, approvals, matching, deal room, closing tracker, fee billing, monitoring lite, compliance minimum, MIS |
| Phase 2 (scale arranger) | Vercel or first cloud move | Account Aggregator live, renewals, full monitoring, lender portfolio dashboards, KRI dashboard |
| Phase 3 (fund or NBFC) | AWS, Azure or Google Cloud in an India region | Loan servicing integration, accounting and waterfalls, collateral management, collections, fund investor portal, regulatory reporting |

**Non-goals for the PoC.** No real borrower personal or financial data until hosting in India and the legal opinion are confirmed (see 11.4). No money movement. No automated credit decisions: a named person approves every credit.

---

## 2. Architecture principles

1. **Portable by design.** Domain code never calls a Vercel-specific API. Storage, queues, cache, email, SMS, e-sign and data providers sit behind interfaces (`packages/adapters`). The app also builds as a Docker image from day one, so the cloud move is a hosting change, not a rewrite.
2. **One Postgres database is the system of record.** No business data in spreadsheets, caches or third-party tools. Redis holds only rate limits and short-lived cache.
3. **Security and controls are part of every feature.** Every write goes through authorisation, validation and the audit log. Sensitive actions need step-up authentication and, where configured, a second approver.
4. **Server-side authority.** All business rules run on the server. The browser is untrusted. Authorisation is checked in the service layer and again by Postgres row-level security.
5. **Every number has provenance.** Each stored fact records its source (data pull, document, user entry), time and actor.
6. **Configuration over code for policy.** Credit policy rules, scorecards, lender profiles, fee schedules, SLAs and templates are versioned configuration, changed under maker and checker.
7. **Human in the loop on credit.** AI drafts, the system checks, a person approves.
8. **Mocks first, vendors later.** Every external integration ships first with a mock adapter and synthetic data, then a real adapter behind a feature flag.

---

## 3. Technology stack

| Concern | PoC on Vercel | Why | Portable path |
|---|---|---|---|
| Language | TypeScript (strict) | One language across app and jobs | Same |
| App framework | Next.js (App Router), React, Tailwind, shadcn/ui | Server components and server actions; runs on Vercel and in containers | Next.js `output: "standalone"` in Docker |
| Monorepo | pnpm workspaces + Turborepo | Shared packages, fast CI | Same |
| Database | PostgreSQL 16 (Vercel Marketplace provider, India region if offered) | Relational, row-level security, JSONB for configs | AWS RDS/Aurora, Azure Database for PostgreSQL, Cloud SQL |
| ORM and migrations | Drizzle ORM + drizzle-kit | SQL-first, typed, no runtime engine | Same |
| Authentication | Better Auth (self-hosted library, data in own Postgres) with organisation, two-factor, passkey, admin and SSO plugins | Users and sessions stay in your database, so nothing to migrate | Same |
| Authorisation | Own policy engine (`packages/authz`) + Postgres RLS | Fine-grained, auditable, testable | Same |
| Background jobs and durable steps | Inngest | Works on Vercel; retries, schedules, step functions | Inngest self-hosted, or Temporal at scale |
| File storage | Vercel Blob behind `StorageAdapter` | Simple for PoC | S3 with Object Lock, Azure Blob immutable storage, GCS bucket lock |
| Cache and rate limits | Upstash Redis behind `KvAdapter` | Serverless friendly | ElastiCache, Azure Cache for Redis, Memorystore |
| Secrets | Vercel environment variables (encrypted) | Built in | AWS Secrets Manager, Azure Key Vault, Google Secret Manager |
| Field encryption | Envelope encryption with a key from `KmsAdapter` (local key in PoC) | PAN, account numbers, phone numbers encrypted at rest | AWS KMS, Azure Key Vault, Cloud KMS |
| AI | Claude via the Anthropic API, model ID in config | Memo drafting and document extraction | Same, or via AWS Bedrock / Google Vertex AI |
| Email | Transactional email provider behind `EmailAdapter` | | Same or SES |
| SMS and WhatsApp | Indian SMS and WhatsApp provider behind `MessagingAdapter` (DLT-registered templates) | Required for OTP and alerts in India | Same |
| Antivirus scanning | ClamAV-compatible scanning service behind `ScanAdapter` | Uploaded files are untrusted | ClamAV container |
| PDF generation | React-PDF or HTML to PDF in a job | Memos, term sheets, invoices | Same |
| Observability | OpenTelemetry, Sentry, structured JSON logs | | CloudWatch, Azure Monitor, Cloud Logging |
| Testing | Vitest, Playwright, Testcontainers for Postgres | | Same |
| CI/CD | GitHub Actions + Vercel preview deployments | Protected main branch, required review | GitHub Actions to cloud |
| Infrastructure as code | Terraform (written in M13, used for the cloud move) | | Same |

Check each vendor's current terms, India region availability and pricing before committing. All vendor choices sit behind adapters, so they can change.

---

## 4. Architecture

### 4.1 Logical layers

1. **Users:** borrowers, lenders, platform staff, referral partners, third-party agencies (valuers, lawyers, technical experts).
2. **Edge:** CDN, TLS, web application firewall, bot protection, rate limiting.
3. **Applications (one Next.js app, four route groups):**
   - `/(borrower)` borrower portal
   - `/(lender)` lender and investor portal
   - `/(staff)` staff workspace: CRM, underwriting, approvals, deal management, monitoring
   - `/(admin)` admin and controls console
   - plus `/(partner)` for referral partners and `/(agency)` for agencies (small, task-based)
4. **API layer:** server actions and route handlers. Every call passes through: session check, organisation context, permission check, input validation (Zod), rate limit, audit write.
5. **Domain services (`packages/core`):** one service per module (section 6).
6. **Platform services:** workflow and task engine, controls and exceptions hub, audit log, notification hub, integration hub, document service, AI service, configuration service.
7. **Data:** Postgres (system of record), object storage (documents, write-once for signed records), Redis (rate limits, cache), secrets and keys.
8. **External services:** KYC and KYB, credit bureaus, GST data, MCA data, litigation data, Account Aggregator (through a partner lender or licensed technology provider), bank statement analysis, e-sign and e-stamp, penny-drop bank verification, email, SMS and WhatsApp, Claude API.

### 4.2 Request path for a sensitive action (example: approving a credit memo)

1. Browser calls server action `approveMemo(memoId, decision, comment)`.
2. Middleware confirms the session is valid, not idle-expired, and MFA-verified within the last 10 minutes (step-up). If not, the user is prompted for MFA.
3. `authz.require(user, "memo.approve", memo)` checks role, delegation-of-authority limit against the deal amount and risk grade, and segregation of duties (the approver did not prepare the memo or originate the deal).
4. Zod validates the input.
5. Service checks the memo's numeric verification status is `passed` and the scorecard version is locked.
6. One database transaction writes the approval, moves the workflow state, writes an audit event (hash-chained) and enqueues notifications.
7. Inngest job sends notifications and updates the task queues.

### 4.3 Deployment views

**PoC (Vercel):** Next.js on Vercel (functions pinned to the Mumbai region, `bom1`), Postgres from the Vercel Marketplace, Vercel Blob, Upstash Redis, Inngest Cloud, Sentry. Three environments: `preview` (per pull request, seeded synthetic data), `staging`, `production-poc`.

**Scale (AWS example, India region `ap-south-1`):** CloudFront + AWS WAF → Application Load Balancer → ECS Fargate services (`web`, `worker`) from the same Docker image → RDS PostgreSQL Multi-AZ with read replica → S3 with Object Lock for documents → ElastiCache Redis → Secrets Manager and KMS → Inngest self-hosted or Temporal → CloudTrail, GuardDuty, Security Hub, CloudWatch. Backups to a second India region (`ap-south-2`, Hyderabad). Azure and Google equivalents are in section 12.

---

## 5. Identity, sign-in and access control

### 5.1 Organisations (tenants)

Every user belongs to one or more organisations. Organisation types:

| Type | Examples | Sees |
|---|---|---|
| `platform` | Your company | Everything their role allows |
| `borrower` | An MSME | Only its own company, deals, documents, tasks |
| `lender` | A bank, NBFC, AIF, family office | Only deals it has been given access to, and its own portfolio |
| `partner` | A CA firm, machinery dealer | Only leads it referred and their status |
| `agency` | Valuer, law firm, technical consultant | Only files and tasks assigned to it |

Every tenant-scoped table has `org_id`. Postgres RLS policies use `current_setting('app.org_id')` and `app.user_id`, set per transaction by the data access layer. Platform staff access to borrower data is logged as a data access event.

### 5.2 Sign-in methods

| User group | Primary sign-in | Second factor | Session rules |
|---|---|---|---|
| Platform staff | SSO through the company's Google Workspace or Microsoft Entra (OIDC), or email and password | Required: passkey or authenticator app (TOTP) | 15-minute idle timeout, 10-hour absolute; one active session per device list; optional IP allowlist for admin |
| Lender users | Email and password, invite only | Required for all lender users: passkey or TOTP | 30-minute idle, 12-hour absolute |
| Borrower users | Mobile or email one-time code, then password set at first sign-in | Required for borrower admin; optional for other borrower users, with step-up for sensitive actions | 30-minute idle |
| Partner and agency users | Email and password, invite only | TOTP required for agency users | 30-minute idle |

Common rules:

- Passwords: minimum 12 characters, checked against breached-password lists, hashed by Better Auth (scrypt or Argon2).
- Lockout after 5 failed attempts for 15 minutes; rate limits per IP and per account.
- Email and mobile verification before any access.
- Invitations expire after 72 hours and are single-use; staff can send one again with a fresh link.
- **Self sign-up (Dec 2026, owner's request).** Borrowers, lenders and referral partners may also create their own account at /register: the email address is proved with a code first, then a password, then a guided profile (second factor, organisation details, platform terms). The account has no membership and sees no business data until platform staff approve it. A borrower or lender becomes its organisation's admin, a privileged role, so approval is maker and checker. Staff accounts stay invitation only. A feature flag (auth.self_signup) switches self sign-up off.
- **Owner set-up.** The owner's own admin account comes from a single-use link emailed to OWNER_EMAIL at deploy, not from a shared password.
- **Step-up authentication** (fresh MFA within 10 minutes) for: credit approval, changing bank details, approving payouts, changing roles, changing configuration, exporting data, signing documents.
- Users can see and revoke their active sessions. Admins can force sign-out.
- Sign-in, failed sign-in, MFA change, password change and session revocation all write audit events, and suspicious patterns raise security alerts.
- **No impersonation.** Support uses a read-only "view as" mode that needs a reason, is time-limited, is shown to the user, and is logged.
- **Break-glass account:** one emergency super-admin, credentials split between two people, every use alerts the risk and compliance head.

### 5.3 Roles

Platform roles:

| Role | Main permissions | Cannot |
|---|---|---|
| `super_admin` (break-glass only) | Everything | Used only in emergencies |
| `platform_admin` | Users, organisations, technical settings | Approve credit, approve payouts, change credit policy alone |
| `relationship_manager` | Leads, borrower contacts, deal creation, tasks | Approve credit, change bank details, see other RMs' private notes unless shared |
| `credit_analyst` | Data pulls, spreading, pillar assessments, memo drafts | Approve credit |
| `credit_officer` | Recommend, approve within delegated limit, clear exceptions | Approve deals they prepared or originated |
| `credit_committee_member` | Vote on committee deals | Vote on deals they prepared |
| `credit_head` | Propose credit policy and scorecard changes, approve within higher limit | Release policy changes without checker |
| `structuring_lead` | Matching, teasers, deal room, allocations, term sheets | Approve credit |
| `portfolio_analyst` | Monitoring, covenants, alerts, lender reports | Approve own reports for release |
| `finance_ops` | Invoices, payouts (as maker), reconciliations | Approve own payouts, create and pay the same payee |
| `risk_compliance` | Control register, control tests, exceptions, KYC/AML review, grievances | Operational approvals |
| `auditor` | Read-only access to everything including audit log | Any write |
| `support` | Borrower and lender help, read-only view-as with reason | Any write to deal or credit data |

External roles: `lender_admin`, `lender_credit`, `lender_viewer`; `borrower_admin`, `borrower_finance`, `guarantor` (sees only consents and documents they must sign); `partner_user`; `agency_user`.

### 5.4 Permissions and policy engine

- Permissions are strings like `deal.create`, `memo.approve`, `bank_account.change`, `payout.approve`, `config.change`, `config.approve`, `user.role.assign`, `data.export`.
- Roles map to permissions in a seeded table; changes to role mappings go through maker and checker.
- `authz.require(user, permission, resource)` evaluates:
  1. role grants the permission in this organisation
  2. resource belongs to an organisation the user can act in (and, for lenders, the deal room access grant exists and is unexpired)
  3. attribute rules: delegation-of-authority limits by amount and risk grade, assignment (agency users only on assigned tasks)
  4. segregation-of-duties rules (5.5)
- Every denial is logged. Unit tests cover the full permission matrix.

### 5.5 Segregation-of-duties rules (enforced in code and tested)

1. The person who prepared a memo cannot approve it or vote on it.
2. The RM who originated a deal cannot approve its credit.
3. The person who created or changed a payee bank account cannot approve a payout to it.
4. The maker of any configuration change cannot be its checker.
5. A user cannot change their own role or permissions.
6. Lender report preparer cannot release the same report.
7. A user cannot clear an exception they caused.

### 5.6 Admin console (`/(admin)`)

| Screen | What it does | Controls |
|---|---|---|
| Users and organisations | Invite, deactivate, assign roles, force sign-out, reset MFA | Privileged role assignments need a checker; reset MFA needs step-up and identity check |
| Roles and permission matrix | View and propose changes to role mappings | Maker and checker |
| Configuration centre | Credit policy rules, scorecard versions, lender profile templates, fee schedules, document templates, workflow SLAs, delegation-of-authority limits | Every change versioned, maker and checker, effective date, diff view |
| Integrations | Enable adapters, view health, switch mock or live | Secrets live in the secret store, never shown after save |
| Feature flags | Turn features on per environment and organisation | Logged |
| Audit log explorer | Search by user, entity, action, time; verify hash chain | Read-only; export needs step-up and is logged |
| Controls and exceptions | Control register, control runs, exceptions with ageing, KRI dashboard | Risk and compliance owns |
| Reconciliations | Run and review reconciliations, sign off breaks | Maker and checker on sign-off |
| Data retention | Retention rules, scheduled deletion on consent end, legal holds | Deletion jobs logged; legal hold blocks deletion |
| Security | Active sessions, failed sign-ins, IP allowlist, break-glass log | Alerts to risk and compliance |
| System health | Job queues, failed jobs, integration errors | Retry with audit |

---

## 6. Domain modules and services

Module numbers match the business page. Each module is a folder in `packages/core/src/<module>` with `service.ts`, `schema.ts` (Zod), `policies.ts`, `events.ts` and tests.

| # | Module | Key services | Main tables |
|---|---|---|---|
| 1 | Relationship CRM | leads, activities, referral partners, partner payouts | `leads`, `activities`, `referral_partners`, `referral_agreements` |
| 2 | Borrower portal | onboarding, KYC/KYB, consents, document checklist, borrower tasks, submissions to lenders | `borrowers`, `persons`, `borrower_persons`, `kyc_checks`, `consents`, `documents`, `doc_requirements`, `tasks` |
| 3 | Lender portal | lender onboarding, mandates, deal room, Q&A, commitments, portfolio view, reports | `lenders`, `lender_mandates`, `deal_room_grants`, `questions`, `answers`, `commitments`, `lender_reports` |
| 4 | Matching and syndication | match scoring, teasers, NDAs, allocations, term sheets, non-circumvention log | `matches`, `teasers`, `ndas`, `allocations`, `term_sheets`, `deal_views` |
| 5 | Data and consent layer | data pull orchestration, provenance, consent lifecycle | `data_pulls`, `data_points`, `consents`, `consent_events` |
| 6 | Underwriting | spreading, seven pillars, scorecard engine, fraud checks, lender gap analysis | `financial_statements`, `spreads`, `pillar_assessments`, `scorecard_versions`, `scores`, `fraud_flags`, `lender_gaps` |
| 7 | Approval workflow | delegation of authority, committee, votes, deviations, decline and send-back | `approvals`, `committee_meetings`, `votes`, `deviations`, `declines` |
| 8 | Documentation | templates, document generation, e-sign, closing tracker | `templates`, `generated_docs`, `signatures`, `closing_conditions` |
| 9 | Loan servicing (Phase 3) | adapter to servicing system | `facilities`, `schedules`, `repayments` |
| 10 | Accounting and payouts | fee letters, invoices with GST, receipts, payouts, waterfall (Phase 3) | `fee_letters`, `invoices`, `receipts`, `payees`, `bank_accounts`, `payouts`, `ledger_entries` |
| 11 | Collateral | asset register, title, encumbrance, valuation, insurance, security cover | `collateral_assets`, `title_reports`, `encumbrance_checks`, `valuations`, `insurance_policies`, `security_cover_calcs` |
| 12 | Monitoring | snapshots, covenants, alerts, watchlist | `covenants`, `covenant_tests`, `monitoring_snapshots`, `alerts`, `watchlist_reviews` |
| 13 | Collections (Phase 3) | escalation workflow, legal actions | `collection_cases`, `legal_actions` |
| 14 | Compliance | KYC/AML screening, grievances, consent register, regulatory reports | `screenings`, `grievances`, `reg_reports` |
| 15 | Identity, access, audit | section 5, audit log | Better Auth tables, `roles`, `role_permissions`, `memberships`, `audit_events`, `data_access_events` |
| 16 | Management reporting | MIS, board pack, portfolio analytics | SQL views and materialised views |
| 17 | Integration and notifications | adapters, webhooks, notification templates and log | `integration_calls`, `webhooks`, `notifications` |
| 18 | Workflow and task engine | deal state machine, tasks, SLAs, escalation | `workflow_instances`, `workflow_transitions`, `tasks`, `sla_timers` |
| 19 | Controls hub | control register, control runs, exceptions, reconciliations, KRIs | `controls`, `control_runs`, `exceptions`, `reconciliations`, `recon_breaks`, `kri_values` |
| — | Configuration service | versioned configs with maker and checker | `config_items`, `config_versions`, `change_requests` |
| — | Document service | upload, scan, hash, classify, version, extract | `documents`, `document_versions`, `extractions` |
| — | AI service | memo drafting, document extraction, guardrails | `ai_runs` |

### 6.1 Deal state machine (module 18)

States: `lead` → `qualified` → `mandated` → `onboarding` → `analysis` → `diligence` → `memo_draft` → `in_approval` → `approved` → `outreach` → `lender_review` → `term_sheet_signed` → `closing` → `disbursed` → `monitoring` → `renewal_due` → `closed`.

Exit states: `declined`, `withdrawn`, `dropped_by_lenders`.

Rules:
- Each transition has a guard (for example `analysis → diligence` needs all mandatory data pulls done or manually overridden with a recorded reason).
- Each state creates its standard tasks with owners and SLA timers from configuration.
- SLA breach escalates to the owner's manager and raises an exception if breached twice.
- `in_approval` can return to `memo_draft` (send-back) or move to `declined`.
- `lender_review` can loop: lender question → borrower task → answer → shared with all lenders in the deal.
- Lender drop-out triggers re-matching for the shortfall.
- Every transition writes `workflow_transitions` and an audit event.

### 6.2 Underwriting details (module 6)

- **Spreading:** standard chart of accounts mapping from audited and provisional statements; manual mapping UI with audit; ratios computed in code with unit tests against hand-worked examples.
- **Seven pillars:** financials; business and industry; promoters, guarantors and group; collateral, title and encumbrance; legal and statutory compliance; purpose, structure and end use; ESG and exclusions. Each pillar has a checklist from configuration, findings, a grade and open items.
- **Scorecard engine:** JSON rules DSL (conditions, weights, knock-outs) stored as versioned config. The version used is locked to the deal at approval. Champion and challenger mode runs a candidate version in shadow.
- **Fraud checks:** GST sales against bank credits, circular transactions between related parties, round-tripping patterns, document tamper flags, mismatches between filed and uploaded accounts.
- **Lender gap analysis:** compares the diligence pack with each shortlisted lender's profile; hard fails remove the lender from matching; soft gaps become tasks.

### 6.3 Memo generation (AI service)

1. Assemble a structured "memo input" JSON from verified data only (spreads, pillar findings, collateral, scores), each item with a source ID.
2. Call Claude with a fixed system prompt, the memo template for the target format, and the JSON. Instruct it to cite source IDs for every figure and to write "not available" rather than guess.
3. **Numeric verification:** parse every number in the draft, match it to a source item, recompute derived ratios. Any unmatched or mismatched figure blocks submission and is highlighted.
4. Analyst edits and confirms each section; credit officer signs the whole.
5. Store prompt version, model ID, input hash and output in `ai_runs`.
6. Never send data that is not needed for the memo. Strip identifiers like PAN and account numbers from prompts.

### 6.4 Matching (module 4)

- Hard filter on lender profile limits (sector, ticket, tenor, minimum debt service cover, security cover, exclusions).
- Score on fit (pricing, past bids by that lender on similar deals, current appetite) with an explanation for each ranking.
- Borrower approves the lender list before names are shared.
- Teaser is generated without identifying details; full access only after the NDA is signed.
- Every view and download in the deal room is logged to `deal_views` for non-circumvention.
- Phase 3: allocation policy for your own fund versus outside lenders, enforced and logged.

### 6.5 Money flows (module 10)

- Arranger never receives or holds loan money.
- Fee invoice generated automatically when every lender's disbursement confirmation is recorded; GST computed from configured rates.
- New bank accounts: penny-drop verification, name match, then a call-back confirmation recorded by a second user.
- Payouts (referral fees, refunds): maker creates, checker approves with step-up; limits by amount; no self-approval; batch file export only (no direct bank API in PoC).

---

## 7. Data model essentials

Conventions for every table:

- `id` UUID v7, `org_id` where tenant-scoped, `created_at`, `created_by`, `updated_at`, `updated_by`, `version` (optimistic locking), `deleted_at` (soft delete for business records; hard delete only via retention jobs).
- Money stored as integer paise (`bigint`) with a `currency` column; never floating point.
- Percentages and rates stored as `numeric(9,6)`.
- Sensitive fields (PAN, Aadhaar reference, account numbers, mobile numbers) encrypted at the application layer, with a separate keyed hash column for lookups.
- Every row created from external data links to `data_pulls.id` or `documents.id`.

Key relationships:

- `borrowers` 1–n `deals`; `deals` 1–1 `workflow_instances`; `deals` 1–n `tasks`, `documents`, `memos`, `approvals`, `matches`, `commitments`, `closing_conditions`.
- `persons` n–n `borrowers` through `borrower_persons` (role: promoter, director, guarantor).
- `lenders` 1–n `lender_profile_versions`; each `match` records the profile version used.
- `collateral_assets` n–n `deals` (an asset can secure more than one facility); `title_reports`, `encumbrance_checks`, `valuations` link to assets.
- `documents` 1–n `document_versions` with SHA-256 hash; signed documents stored write-once.

Audit log:

- `audit_events(id, occurred_at, actor_user_id, actor_org_id, action, entity_type, entity_id, before jsonb, after jsonb, ip, user_agent, request_id, prev_hash, hash)`.
- Append-only: the application database role has INSERT but not UPDATE or DELETE on this table.
- `hash = sha256(prev_hash || canonical_json(event))`; a nightly job verifies the chain and raises an exception on any break.
- Data reads of sensitive records write `data_access_events`.

---

## 8. Integrations (all behind adapters, mock first)

| Adapter | PoC | Live (Phase 1 or 2) | Notes |
|---|---|---|---|
| `KycAdapter` | Mock with synthetic responses | KYC and KYB provider: PAN, GSTIN, CIN, Udyam, CKYC, video KYC | |
| `BureauAdapter` | Mock | Commercial and consumer bureau via provider | Consent required |
| `GstAdapter` | Mock | GST data through a GST Suvidha Provider | Consent required |
| `McaAdapter` | Mock | MCA filings and charges via data provider | |
| `LitigationAdapter` | Mock | Court records search provider | |
| `BankStatementAdapter` | Parse uploaded PDFs with a parser and AI extraction | Bank statement analysis provider | Tamper checks |
| `AccountAggregatorAdapter` | Mock | Through a partner lender or licensed technology provider | Verify regulatory route first |
| `ESignAdapter` | Mock | Aadhaar e-sign and DSC provider, e-stamping | |
| `PennyDropAdapter` | Mock | Bank account verification provider | |
| `CersaiAdapter`, `LandRecordsAdapter` | Manual upload of reports | Provider or manual where states differ | |
| `EmailAdapter`, `MessagingAdapter` | Console and test inbox | Live providers | DLT template IDs for SMS |
| `StorageAdapter`, `KvAdapter`, `KmsAdapter`, `ScanAdapter` | Vercel Blob, Upstash, local key, mock scan | Cloud equivalents | |
| `AiAdapter` | Claude via Anthropic API | Same or via a cloud provider | |

Every call writes `integration_calls` (request ID, adapter, status, latency, cost, consent ID) without storing full sensitive payloads in logs. Each adapter has retries with backoff, a circuit breaker and a manual fallback path that creates a task.

---

## 9. Controls built into the implementation

| Control | Implementation |
|---|---|
| Maker and checker | Generic `change_requests` table and service used by config, roles, bank accounts, payouts, reconciliation sign-off, report release |
| Segregation of duties | Rules in `packages/authz/sod.ts`, unit tests for each rule |
| Step-up authentication | `requireFreshMfa(10 min)` guard on sensitive actions |
| Validation | Zod schemas on every input; database constraints (not null, check, foreign keys, unique) as a second line |
| Provenance | `source_type`, `source_id` on data points; UI shows source on hover |
| Document integrity | SHA-256 on upload; virus scan before anyone can open; write-once storage for signed records |
| Numeric verification of memos | Section 6.3 step 3 |
| Version locking | Scorecard, policy and lender profile versions recorded on each decision |
| Exceptions | Any failed check calls `controls.raiseException(code, entity, severity)`; ageing and escalation by job |
| Reconciliations | Jobs: CRM deals vs mandates vs deal register (monthly); disbursement confirmations vs invoices vs receipts (weekly); referral payouts vs disbursed deals and tax deducted (monthly); Phase 3: loan system vs ledger vs bank (daily) |
| KRIs | Open exceptions by age, data error rates, SLA breaches, overrides and deviations, failed jobs, reconciliation breaks |
| Control register | `controls` table seeded from the risk and control matrix; `control_runs` record automated and manual tests with evidence links |
| Data retention | Retention rules per document and data type; deletion jobs on consent end; legal hold flag |
| Change management | Protected main branch, pull request review, CI tests, migrations reviewed, production deploy approval |

---

## 10. Repository structure

```
/
├─ apps/
│  └─ web/                 Next.js app: (borrower) (lender) (staff) (admin) (partner) (agency)
├─ packages/
│  ├─ core/                Domain services by module
│  ├─ db/                  Drizzle schema, migrations, RLS policies, seed (synthetic data)
│  ├─ authz/               Permissions, roles, policy engine, SoD rules
│  ├─ auth/                Better Auth configuration and plugins
│  ├─ workflow/            Deal state machine, tasks, SLA timers
│  ├─ controls/            Exceptions, reconciliations, KRIs, control runs
│  ├─ adapters/            Interfaces and mock + live implementations
│  ├─ ai/                  Prompts, memo pipeline, numeric verifier
│  ├─ jobs/                Inngest functions
│  ├─ ui/                  Shared components
│  └─ config/              Env schema (Zod), feature flags
├─ docs/                   SPEC.md, ADRs, runbooks, risk and control matrix
├─ infra/                  Dockerfile, docker-compose (local), Terraform (cloud)
└─ .github/workflows/      CI
```

Local development: `docker compose up` starts Postgres, Redis, Inngest dev server and a mail catcher; `pnpm dev` runs the app; `pnpm db:seed` loads synthetic borrowers, lenders and deals.

---

## 11. Execution plan: milestones

Each milestone is one or more pull requests. A milestone is done only when its acceptance criteria pass in CI and on the staging deployment. Build in this order; later milestones depend on earlier ones.

### M0 · Foundations
- Monorepo, TypeScript strict, ESLint, Prettier, Turborepo, pnpm.
- Env schema with Zod; fail fast on missing config.
- Postgres connection, Drizzle setup, first migration, RLS enabled on all tenant tables.
- Docker build of the app (`standalone`), docker-compose for local.
- GitHub Actions: lint, typecheck, unit tests, migration check, Docker build, Playwright smoke.
- Vercel project with preview, staging and production-poc; functions in `bom1`.
- Sentry, OpenTelemetry, structured logging with request IDs.
- Synthetic data seed generator (no real data anywhere).

**Acceptance:** CI green; preview deploy per pull request; Docker image runs locally against docker-compose; RLS blocks a cross-tenant query in a test.

### M1 · Identity, sign-in and audit
- Better Auth with organisations, two-factor (TOTP), passkeys, admin plugin, SSO (OIDC) for staff.
- Sign-in flows for each user group (5.2), invitations, email and mobile verification, OTP for borrowers.
- Session rules, idle timeout, session list and revoke, lockout, rate limits.
- Step-up MFA guard.
- Audit log with hash chain and nightly verification job; data access events.
- Security headers (CSP, HSTS, frame-ancestors), CSRF protection, secure cookies.

**Acceptance:** Playwright tests for every sign-in path, MFA enrolment, lockout, session expiry and step-up; audit chain verification test detects a tampered row.

### M2 · Authorisation and admin console
- Roles, permissions, memberships, policy engine, SoD rules (5.3 to 5.5).
- Generic maker and checker (`change_requests`).
- Admin screens: users and organisations, roles and permission matrix, security, audit log explorer, system health, feature flags.
- Configuration service with versioning, diff and effective dates.

**Acceptance:** permission matrix test covers every role and permission; each SoD rule has a passing test and a failing attempt test; a privileged role assignment cannot complete without a different checker.

### M3 · Workflow, tasks and controls hub
- Deal state machine (6.1) with guards, task templates and SLA timers from configuration.
- Task inbox for staff, borrowers, lenders, agencies.
- Inngest jobs for SLA checks and escalation.
- Controls hub: control register, exceptions with ageing, KRI calculations, admin screens.

**Acceptance:** a deal can be moved through every state in a test, illegal transitions are rejected, SLA breach escalates and raises an exception.

### M4 · CRM and referral partners
- Leads, activities, deal creation, qualification checklist from credit policy.
- Referral partner onboarding with agreement and partner codes; partner portal.
- Borrower mandate letter generation and e-sign (mock).

**Acceptance:** lead to mandated deal flow works end to end; partner sees only own leads.

### M5 · Borrower onboarding, documents and consent
- Borrower portal: company and person records, KYC and KYB (mock adapter), guarantor invitations.
- Consent capture, register, expiry, withdrawal; consent check before any data pull.
- Document service: upload, virus scan, hash, classification, versioning, checklists by loan type, reminders.
- Tamper checks on PDFs.

**Acceptance:** data pull without consent is impossible (test); uploaded file is unreadable until scanned; checklist completion drives workflow guard.

### M6 · Lender onboarding and requirement profiles
- Lender organisation onboarding, KYC, authorised signatories.
- Fee and non-circumvention agreement e-sign before portal access.
- Lender requirement profiles (hard limits, acceptable security and haircuts, diligence standards, formats), versioned, editable by lender admin with platform checker.

**Acceptance:** lender without signed agreement cannot see any deal; profile changes create new versions.

### M7 · Data layer
- Adapters with mocks: GST, bureau, MCA, litigation, bank statements (upload parser + AI extraction), Account Aggregator (mock).
- Data pull orchestration with provenance, retries, circuit breakers, manual fallback tasks.
- Cross-checks: GST vs bank credits, AA vs uploaded statements, audited accounts vs MCA filings.

**Acceptance:** each data point shows its source; vendor failure creates a fallback task; cross-check mismatches raise exceptions.

### M8 · Underwriting and collateral diligence
- Spreading with mapping UI.
- Seven pillar assessments with configurable checklists.
- Scorecard engine (rules DSL), versioning, champion and challenger.
- Fraud checks.
- Collateral register, title and encumbrance records, valuation records, insurance, security cover per lender.
- Field visit reports (mobile-friendly, photos with location and time).
- Agency assignment and report intake.
- Lender gap analysis.

**Acceptance:** ratio and scorecard calculations match signed golden test cases; security cover calculation matches hand-worked examples for three lender profiles; gap analysis produces correct tasks.

### M9 · Memo and approvals
- Memo pipeline (6.3) with numeric verification and lender-format templates.
- Approval workflow: delegation of authority, committee meetings and votes, deviations, send-back, decline with reasons and revisit date.
- PDF generation of approved memo, stored write-once.

**Acceptance:** a memo with a changed figure fails verification; approver beyond limit is blocked; preparer cannot vote; decline sends borrower message and sets revisit date.

### M10 · Matching and deal room
- Matching engine with hard filters and explained ranking.
- Borrower approval of lender list, anonymous teaser, NDA e-sign, deal room grants with expiry.
- Data room viewer with watermarking and view logging.
- Q&A routed to borrower tasks; answers shared with every lender in the deal.
- Commitments, allocation, term sheet generation.
- Re-matching on lender drop-out.

**Acceptance:** lender failing a hard limit never sees the deal; no lender sees the borrower name before NDA; every view is logged.

### M11 · Closing, fees and money controls
- Closing tracker per lender (conditions, owners, dates).
- Disbursement confirmations from lenders.
- Fee letters, automatic GST invoices on full disbursement confirmation, receipts.
- Payees and bank accounts with penny-drop (mock) and call-back confirmation.
- Referral payouts with tax deduction, maker and checker, step-up, payout export file.
- Weekly three-way reconciliation job with break handling.

**Acceptance:** invoice amount equals fee letter terms; payout cannot be approved by its maker or by the person who added the bank account; reconciliation flags a missing receipt.

### M12 · Monitoring, compliance and MIS
- Covenants and tests, quarterly data refresh, alerts, watchlist.
- Submit-once borrower submissions shared to all lenders on the deal.
- Lender reports with preparer and releaser.
- Grievance workflow with time limits; KYC/AML screening; consent register report.
- MIS dashboards: pipeline, conversion, fees, time in stage, portfolio quality; KRI dashboard.

**Acceptance:** covenant breach raises an alert within the configured time; report cannot be released by its preparer; grievance escalates when overdue.

### M13 · Hardening and PoC exit
- Outside penetration test and fixes; dependency and secret scanning in CI.
- Load test of key flows.
- Backup restore drill.
- Control testing by risk and compliance against the control register.
- Runbooks: incident, break-glass, restore, key rotation.
- Terraform for the target cloud, written and reviewed (not applied).

**Acceptance (Phase 1 gate):** 10 synthetic deals end to end on staging; no high or critical security findings open; all key controls tested; restore completed within target.

### Phase 2 milestones (outline)
- M14 Account Aggregator live through the chosen route; consent durations for monitoring.
- M15 Live vendor adapters behind flags; vendor fallback drills.
- M16 Renewals calendar and re-underwriting; borrower relationship features.
- M17 Full monitoring with monthly refresh and early-warning models; lender portfolio dashboards; webhooks for lenders.
- M18 Matching version 2 learning from bids; scorecard recalibration with champion and challenger.
- M19 ISO 27001 controls evidence; first internal audit.

### Phase 3 milestones (outline)
- M20 Cloud migration (section 12).
- M21 Servicing system integration; e-NACH and UPI AutoPay mandates through the servicing provider.
- M22 Ledger, waterfall payouts, Ind AS 109 expected credit loss inputs, daily reconciliation.
- M23 Collateral management after disbursement, CERSAI and ROC filings tracking.
- M24 Collections and recovery workflow.
- M25 Fund investor portal: capital calls, distributions, statements; allocation policy enforcement.
- M26 Regulatory reporting with two-person sign-off.

---

## 12. Cloud migration plan

**Triggers to move off Vercel:** real borrower data in production; a lender or regulator requires India-only hosting with full audit evidence; launch of the fund or NBFC; scale or cost.

**Service mapping:**

| Need | AWS (ap-south-1) | Azure (Central India) | Google Cloud (asia-south1) |
|---|---|---|---|
| App containers | ECS Fargate or EKS | Azure Container Apps or AKS | Cloud Run or GKE |
| Postgres | RDS / Aurora PostgreSQL Multi-AZ | Azure Database for PostgreSQL Flexible Server (zone redundant) | Cloud SQL for PostgreSQL (HA) |
| Object storage, write-once | S3 + Object Lock | Blob Storage with immutability policies | Cloud Storage with bucket lock |
| Cache | ElastiCache Redis | Azure Cache for Redis | Memorystore |
| Secrets and keys | Secrets Manager, KMS | Key Vault | Secret Manager, Cloud KMS |
| Edge and firewall | CloudFront + WAF + Shield | Front Door + WAF | Cloud CDN + Cloud Armor |
| Jobs | Inngest self-hosted on Fargate, or Temporal | Same on Container Apps | Same on Cloud Run |
| Logging and audit | CloudWatch, CloudTrail, GuardDuty, Security Hub | Monitor, Sentinel, Defender | Cloud Logging, Security Command Center |
| DR region | ap-south-2 (Hyderabad) | South India | asia-south2 (Delhi) |

**Steps:**
1. Apply Terraform for the target environment; private networking; database not reachable from the internet.
2. Deploy the same Docker image as `web` and `worker` services.
3. Switch adapters by configuration (storage, KV, KMS, secrets).
4. Migrate data: freeze writes, dump and restore Postgres, copy objects with hashes verified, re-verify audit chain.
5. Parallel run read-only for one week; reconcile counts and hashes.
6. DNS cut-over with rollback plan; post-move penetration test.

---

## 13. Instructions for Claude when building (copy into CLAUDE.md)

1. Read `docs/SPEC.md` before starting any milestone. Work one milestone at a time, in order.
2. Never use real personal or financial data. Use the synthetic seed only.
3. Every server action or route handler must call `authz.require`, validate input with Zod, and write an audit event for any change.
4. Never call Vercel-specific APIs from `packages/core`; use adapters.
5. Money is integer paise. Never use floating point for money or rates.
6. Every new table: `org_id` (if tenant-scoped), audit columns, RLS policy, migration, and tests.
7. Every sensitive action: step-up MFA guard, SoD check, and, where listed, maker and checker.
8. Write tests first for calculations (spreading, ratios, scorecard, security cover, fees, GST, waterfalls) using golden cases in `packages/core/test/golden`.
9. Do not weaken a control to make a test pass. If a control blocks a flow, raise it in the pull request description.
10. No secrets in code or logs. No PAN, account number or phone number in logs or AI prompts.
11. Each pull request: what changed, which milestone acceptance criteria it meets, migrations included, screenshots for UI.
12. When a requirement is unclear, add a question to `docs/OPEN_QUESTIONS.md` and pick the safer option.

---

## 14. Open decisions before build

1. Legal opinion on arranger versus Lending Service Provider status (decides digital lending obligations).
2. Account Aggregator route: partner lender or licensed technology provider.
3. Postgres provider with an India region for the PoC, or PoC on synthetic data only.
4. Staff identity provider: Google Workspace or Microsoft Entra.
5. Vendor shortlist for KYC, bureau, GST, bank statements, e-sign, penny-drop, messaging.
6. Record retention periods required by law and by your lenders.

---

## 15. How this spec was checked (five passes)

1. **Against the workflow:** every stage, loop and exception in the workflow map has a state, guard, task or screen in this spec.
2. **Against the 19 modules:** every module has a service, tables and a milestone.
3. **Against the controls framework:** every control area has an implementation in section 9 or 5, and a test in a milestone's acceptance criteria.
4. **Against access risks:** every user group has a sign-in method, MFA rule, session rule and scoped data access; every sensitive action has step-up and SoD.
5. **Against portability:** nothing in domain code depends on Vercel; storage, jobs, cache, keys and secrets all switch by adapter; the same Docker image runs on all three clouds.
