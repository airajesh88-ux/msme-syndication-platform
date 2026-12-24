# Phase 1 (PoC) exit

Status of the Phase 1 gate (SPEC M13) as of 24 December 2026.

| Gate item | Status | Evidence |
|---|---|---|
| 10 synthetic deals end to end on staging | Done locally and in CI on every push; to repeat on staging once a staging database exists | `scripts/phase1-deals.ts`: 10 of 10 deals from lead to monitoring (mandate, onboarding, data, memo, approval, matching, NDA, commitment, term sheet, closing, disbursement, fee invoice, covenants, two quarterly submissions), audit chain intact; also 20 deals with 10 at once |
| No high or critical security findings open | In-house checks pass; outside test still to book | CI: dependency audit (no high or critical advisories), secret scan of the whole history (gitleaks), CSP, HSTS and origin checks; the outside penetration test needs a vendor (open question) |
| All key controls tested | Plan written; the tests are risk and compliance's to perform | [Control testing plan](runbooks/control-testing.md); every control in the register is now live, including REC-01 to REC-03 |
| Restore completed within target | Done (local copy); target proposed | [Restore runbook](runbooks/restore.md): 95 tables, 1,713 rows, 593 audit events restored and verified in about a second; CI repeats it on every push |
| Load test of key flows | Done (local) | `scripts/load-test.ts`: 20 users for 30 seconds on one local server, 1,138 requests, p50 518 ms, p95 762 ms, no errors |
| Runbooks | Done | [Incident](runbooks/incident.md), [break-glass](runbooks/break-glass.md), [restore](runbooks/restore.md), [key rotation](runbooks/key-rotation.md) |
| Terraform for the target cloud | Written, validated in CI, not applied | `infra/terraform/aws` |

## Found and fixed during hardening
- Deal codes could clash when two deals were created at the same moment; they now come from a database sequence, and invoice numbers are issued one at a time so the series has no gaps.
- A burst of requests could hold every database connection while each waited for one more; transactions opened inside another now use their own small pool, and a request waiting too long for a connection fails instead of hanging.
- The lender's disbursement form did not show, because a lender cannot read workflow records; the stage is now read for it once its own access to the deal is confirmed.

## Stand-ins to replace before real data
- Vendors are test adapters: KYC and KYB, bureau, GST, MCA, litigation, Account Aggregator, e-sign, penny drop, sanctions and PEP lists, email and SMS (decision 5).
- The credit memo is written from templates filled with the deal's figures; drafting with Claude needs an Anthropic API key.
- Invoices are plain text with GST at the configured rate; GST e-invoicing (IRN) and a designed PDF come later. Tax deducted on referral payouts uses a 2% placeholder rate.
- Hosting is Vercel and Neon in Washington, D.C.; the database and functions must move to an India region together before any real borrower or lender data (decision 3).
- `CRON_SECRET` is not set in Vercel, so the daily controls run only when staff open Deals or Tasks (deadline check) or someone runs a job from Admin → Jobs.
