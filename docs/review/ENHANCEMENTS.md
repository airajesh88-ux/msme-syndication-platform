# Ranked enhancements from the role review

24 December 2026. One list, built from the gaps in [ROLE_REVIEW.md](ROLE_REVIEW.md) and the defects
the role testers found ([TEST_REPORT.md](TEST_REPORT.md)).

**Status, 24 December (evening).** The five defects and every item marked **Built** below are in the
code, each with a role test that now passes (227 tests pass; 11 gap cases remain expected failures).
What is left needs an owner decision, a vendor or counsel, or is a larger build listed as not built.

**How it is ranked.** Defects first (the platform claims the behaviour and does not deliver it, and
each fix is small). Then launch blockers (nothing real can run until they close). Then the rest by
severity, by how many of the 11 roles each one helps, and by effort.

**Who acts.** *Build*: code change, can be done here. *Owner*: needs Raj's decision, account or
money. *Vendor*: needs a provider chosen and contracted. *Counsel*: needs a lawyer.

Effort: S (under a day), M (a few days), L (a week or more).

## Defects to fix first (all five fixed on 24 December)

| Rank | ID | Enhancement | Roles | Effort | Who |
|---|---|---|---|---|---|
| 1 | DEF-3 | Make signed records write-once in the database: signed mandate letters, accepted referral agreements, signed lender agreements, and accepted term sheets (the current term sheet guard lets every platform session edit them). | Legal, Lender, Borrower, Regulator | S | Build |
| 2 | DEF-5 | Deliver staff notices raised by borrower, lender, partner and agency actions. About ten notices (complaint raised, NDA signed, term sheet accepted, lender list decided, answer given, commitment changed, disbursement confirmed, lender agreement signed, profile change proposed, agency report in) are silently dropped because the lookup of staff runs inside the outside user's session. | COO, Operations, Compliance, Lender, Regulator | S | Build |
| 3 | DEF-4 | Enforce SPEC 5.5 rule 7 (no one clears an exception they caused): exceptions never record who caused them, so the rule never fires. Record the person on control test failures and stage-rule overrides. | Compliance, Regulator, COO | S | Build |
| 4 | DEF-1 | Count open reconciliation breaks in the "Reconciliation breaks" risk indicator (it is fixed at zero, with a stale note). | COO, Compliance | S | Build |
| 5 | DEF-2 | Return a borrower's answer to lenders only after staff release it, in the service as well as on the page. | Lender, Legal | S | Build |

## Launch blockers (before any real borrower or lender data)

| Rank | ID | Enhancement | Roles | Effort | Who |
|---|---|---|---|---|---|
| 6 | TECH-1, REG-1 | Move the database and the app's functions to an India region together. | Technology, Regulator, Compliance, Lender | M | Owner, Build |
| 7 | LEG-3, REG-2 | Get the legal opinion on arranger versus lending service provider; then build what it requires (key fact statement, disclosures, lenders listed for borrowers). **Key fact statement built 24 Dec**, off until counsel decides (setting `compliance.lsp_mode`). | Legal, Regulator, Borrower, CEO | M after opinion | Counsel, Build |
| 8 | LEG-1, LEG-2, LEN-5 | Replace the test signature with Aadhaar e-sign or DSC and e-stamping; replace placeholder agreement texts with counsel's. **24 Dec:** every signature now goes through one e-sign adapter; a licensed provider plugs in there once contracted. | Legal, Lender, Borrower | L | Vendor, Counsel, Build |
| 9 | CMP-3 | Live KYC, KYB, bureau, GST and sanctions/PEP providers behind the existing adapters. | Compliance, Credit, Regulator | L | Vendor, Build |
| 10 | TECH-6 | Outside penetration test by a CERT-In empanelled firm, and fixes. | Technology, Regulator | M | Vendor |

## Before a first live deal

| Rank | ID | Enhancement | Roles | Effort | Who |
|---|---|---|---|---|---|
| 11 | COO-1 | Set `CRON_SECRET` in Vercel and make production refuse to start without it, so the daily controls run by themselves. **Built 24 Dec:** start-up check, and the build stops first. | COO, Compliance, Technology | S | Owner, Build |
| 12 | CMP-4 | Log every staff read of a borrower's records (company, people, bureau, data pulls), not only document downloads. **Built (screens that show company, people, data, underwriting, memo and monitoring).** | Compliance, Regulator, Borrower | M | Build |
| 13 | X-1 | Add management and oversight roles: executive, operations head, sales head, legal counsel, inspector (time-limited). **Built (executive, operations head, sales head, legal counsel, inspector with a fixed end date).** | CEO, COO, Operations, Sales, Legal, Regulator | M | Build |
| 14 | OPS-4, SALES-1 | Catch duplicate leads (company name, GSTIN, PAN, phone) and settle partner attribution at referral time. **Built for company names, which catches the case the testers found; GSTIN and PAN matching wait for those fields on leads.** | Sales, Operations, CEO | S | Build |
| 15 | OPS-1, OPS-2 | Let a manager reassign tasks (one or all of a person's) and change a deal's RM, with a reason and a log entry. **Built (team page, hand-over, change of RM).** | Operations, COO, Sales | M | Build |
| 16 | CR-6 | Send a deal back to credit when lenders' tenor, pricing or conditions move outside what was approved. **Built (tenor change needs a credit approver's sign-off).** | Credit, Lender, Regulator | M | Build |
| 17 | CR-1 | Link borrowers into promoter groups and add up exposure across the group. **Built.** | Credit, Lender | M | Build |
| 18 | CMP-1, LEG-4 | Retention schedule with scheduled deletion or anonymisation, and legal holds that stop it. **Built (rejected leads' contacts removed after the period; closed deals flagged for review, not deleted; periods are placeholders).** | Compliance, Legal, Regulator | M | Counsel (periods), Build |
| 19 | CMP-2, BOR-4 | Data-rights requests (access, correction, erasure, grievance) with a time limit and audit, per the DPDP Act. **Built.** | Compliance, Borrower, Legal | M | Counsel, Build |
| 20 | LEG-6 | Platform terms and privacy notice shown and accepted at first sign-in, with the version recorded. **Built (placeholder text until counsel writes it).** | Legal, Compliance, Borrower | S | Counsel (text), Build |
| 21 | REG-3 | Name the grievance redressal officer and the escalation route in complaint acknowledgements and on the portal. **Built (officer is a placeholder until named).** | Regulator, Borrower, Compliance | S | Owner, Build |
| 22 | CMP-5 | KYC and screening of referral partners before any payout. **Built.** | Compliance, Finance, Sales | S | Build |
| 23 | TECH-2 | Protect `main` (GitHub Pro, or deploy production only from a promoted build) so no unreviewed push reaches production. | Technology, COO | S | Owner |
| 24 | TECH-3 | A staging environment with its own database, used for the Phase 1 gate. **Built 24 Dec:** staging branch and address, own Neon branch per preview, guard against touching production; needs Preview secrets. | Technology | S | Owner, Build |
| 25 | TECH-4 | Files in object storage (Vercel Blob or S3) instead of Postgres, lifting the 4 MB cap. **Built 24 Dec:** private Blob store in Mumbai; the 4 MB cap stays until direct client uploads. | Technology, Borrower, Lender | M | Owner, Build |
| 26 | BOR-1 | Mobile one-time codes through a DLT-registered SMS provider. **Built 24 Dec:** add a verified mobile on the Security page, sign in by SMS code; messages go to the synthetic outbox until an SMS provider and DLT template are contracted. | Borrower, Sales | M | Vendor, Build |
| 27 | REG-4 | Keep logs for 180 days within India (CERT-In). | Regulator, Technology | M | Owner, Build |
| 28 | CR-2 | Repayment schedule on the memo, the term sheet and the DSCR. **Built for the memo (equal principal, whole paise); not yet on the term sheet.** | Credit, Lender | M | Build |
| 29 | CR-3 | Replace placeholder scorecard bands, tolerances and matching weights with the credit policy's values (configuration only). | Credit | S | Owner (credit policy) |
| 30 | TECH-5 | Error monitoring and tracing in production (Sentry or OpenTelemetry). **Built 24 Dec:** Sentry reporting turns on with `SENTRY_DSN`; the start-up check follows once the DSN is set. | Technology, COO | S | Owner, Build |

## Phase 2

| Rank | ID | Enhancement | Roles | Effort | Who |
|---|---|---|---|---|---|
| 31 | LEN-1, TECH-8 | Watermark borrower files per lender and user on download. *Not built: watermarking a borrower's own PDF needs a PDF library added to the project.* | Lender, Legal, Borrower | M | Build |
| 32 | CMP-6 | Support's read-only "view as", time-limited, with a reason and the user told. **Built as a read-only summary view, so nothing is done in the user's name.** | Compliance, Operations, Borrower | M | Build |
| 33 | COO-2 | Escalate to the owner's named manager (a reporting line per user). **Built.** | COO, Operations | M | Build |
| 34 | OPS-3, COO-3 | Workload view per person and role; on-time performance by stage. **Built.** | Operations, COO | S | Build |
| 35 | CEO-1, CEO-3, CEO-4, SALES-2 | MIS: expected-fee forecast, by channel, by lender, by RM. **Built (likelihoods are placeholders).** | CEO, Sales, COO | M | Build |
| 36 | SALES-3, SALES-4 | Follow-up dates on lead activities; partner earnings statement. **Built.** | Sales | S | Build |
| 37 | LEN-3 | A reason when a lender withdraws a firm commitment, and the borrower told. **Built.** | Lender, Borrower | S | Build |
| 38 | BOR-2 | Borrower sees which lenders opened its files, and when. **Built.** | Borrower, Compliance | S | Build |
| 39 | LEG-5 | Non-circumvention report per lender and borrower. **Built.** | Legal, CEO | S | Build |
| 40 | REG-5, REG-6 | Inspection pack; vendor and data-processor register. **Built.** | Regulator, Compliance | M | Build |
| 41 | CEO-2 | Board pack. **Built.** | CEO | M | Build |
| 42 | OPS-5, COO-4, TECH-7 | Job queue (Inngest or a worker) for reminders and checks more often than daily. | COO, Operations, Technology | M | Owner, Build |
| 43 | CR-4 | Read PDF bank statements (needs an Anthropic API key). | Credit | M | Owner, Build |
| 44 | LEN-2 | Structured deal export or API for lenders' systems. **Built as a JSON download; an API is not built.** | Lender | L | Build |
| 45 | LEN-4, CR-7 | Covenant waivers with lender consent; annual-accounts covenants. **Waivers built; annual-accounts covenants not built.** | Lender, Credit | L | Build |
| 46 | BOR-3 | Hindi and regional languages. | Borrower, Sales | M | Build |
| 47 | COO-5, BOR-5, SALES-5, CR-5 | Continuity plan; decline reason categories; lost-lead categories; narrative checks in memos. **Decline and lost-lead categories built; continuity plan and memo narrative checks not built.** | Various | S each | Owner, Build |
