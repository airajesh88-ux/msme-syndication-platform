# Role test suites: results

Run on 24 December 2026 against `main` at 0e5b6af plus the new suites, locally on a fresh copy of the
database with the synthetic seed, and in CI on branch `stabilise/role-review` (run 51588601079: lint,
types, all tests, migration check, restore drill, Phase 1 gate, Playwright, Docker, security and
Terraform all green). Nothing ran against production.

## Totals

| | Cases |
|---|---|
| Existing tests (unit, integration, permission matrix) | 188 pass |
| Role suites: pass | 61 at first run; 70 after the five defects were fixed |
| Role suites: known gaps (the platform does not do this yet) | 49 |
| Role suites: defects (the platform claimed this and did not deliver it) | 9 cases, 5 defects, all fixed on 24 December |
| Unexpected failures | 0 |

Gap and defect cases are written for the behaviour each role wants. They run with vitest's
`it.fails`, so CI stays green while they fail, and each one breaks the run on the day someone builds
the enhancement or fixes the defect, as a reminder to turn it into a normal test. To read why each
one fails: `ROLE_GAPS_SHOW=1 pnpm --filter @msme/auth exec vitest run test/roles`.

## By role

| Role | Suite | Seat used | Pass | Gaps | Defects |
|---|---|---|---|---|---|
| CEO | `ceo.test.ts` | auditor, credit head (no executive role, X-1) | 5 | 5 | 0 |
| COO | `coo.test.ts` | risk and compliance, platform admin | 5 | 3 | 1 |
| Head of Operations | `head-of-operations.test.ts` | credit head, RMs | 5 | 4 | 0 |
| Head of Technology | `head-of-technology.test.ts` | platform admin, risk | 10 | 4 | 0 |
| Head of Sales | `head-of-sales.test.ts` | RMs, partner users | 5 | 5 | 0 |
| Head of Credit and Underwriting | `head-of-credit.test.ts` | credit head, officer, analyst | 6 | 4 | 0 |
| Lender | `lender.test.ts` | Demo Bank admin, credit, viewer; Demo NBFC | 5 | 4 | 2 |
| Borrower | `borrower.test.ts` | Precision Castings admin and finance; Shakti Textiles | 7 | 5 | 0 |
| Legal | `legal.test.ts` | services and database (no legal role, X-1) | 4 | 5 | 4 |
| Compliance | `compliance.test.ts` | risk and compliance | 4 | 5 | 1 |
| Regulator | `regulator.test.ts` | auditor as inspector (no inspector role, X-1) | 5 | 5 | 1 |

## What passes (the platform does what each role relies on)

- **CEO:** MIS pipeline, conversion, fees and portfolio; the fee on a funded deal equals the fee
  letter plus GST; every approval names a decider and memo version; the read-only seat cannot act.
- **COO:** every daily job runs and is recorded; a missed deadline escalates, a second miss raises a
  high exception; failed jobs show in the indicators.
- **Operations:** stage tasks carry an owner role and deadline; a claimed task is one person's;
  stages cannot be skipped without an allowed override; onboarding cannot finish with gaps.
- **Technology:** borrower isolation; append-only audit log with an intact chain; PAN encrypted and
  never logged; admin cannot approve credit, payouts or policy; audit export needs step-up; flags
  logged; security headers and CI security steps present.
- **Sales:** partner referrals need the business's consent and stay private to the partner; one RM
  per lead; private notes hidden from other RMs; rejection needs a reason; no mandate without a
  signed letter.
- **Credit:** scorecard version locked on each score; delegated limits; deviations must be
  acknowledged; decisions record decider, memo version and PDF; committee threshold; a memo with an
  unmatched figure cannot go to approval.
- **Lender:** no borrower name before the NDA; room opens after it and every opening and download
  is logged; the memorandum is watermarked; outsiders and read-only viewers are kept out.
- **Borrower:** no data pull without consent, and none after withdrawal; only the admin with a fresh
  second factor signs; files unreadable until scanned; borrower controls its lender list; decline
  notice with revisit date; complaints and invoices private to the borrower.
- **Legal:** signed letters record name, time, address, method and fingerprint; no double signing;
  NDA records; the borrower cannot edit a term sheet it accepted; unsigned lenders see nothing.
- **Compliance:** possible sanctions/PEP matches held for risk's decision with a note; expired
  consents marked by the daily job; overdue complaints escalate; failed control tests raise
  exceptions the auditor cannot clear.
- **Regulator:** inspector seat reads and verifies the audit log and can change nothing; refusals
  are logged; each approval's decider matches the stage move; audit entries carry actor, address,
  request and hash.

## Defects found (all five fixed on 24 December; their cases are now normal tests)

| ID | What the tester found | Evidence | Severity |
|---|---|---|---|
| DEF-3 | Signed legal records can be changed after signature by any platform session: a signed mandate letter's signer name, an accepted referral agreement's fee, a signed lender agreement's fee, and an accepted term sheet's text all changed when updated. There is no write-once guard on the first three tables, and the term sheet guard lets every platform session through. SPEC 7 and 9 require write-once storage for signed records. | `legal.test.ts` DEF-3, 3b, 3c, 3d | High |
| DEF-5 | Notices to staff raised by outside users are silently dropped. When a borrower raises a complaint, risk and compliance gets nothing; when a lender signs an NDA, the structuring lead gets nothing. The lookup of staff accounts runs inside the outside user's session, where row-level security hides them. About ten notices are affected (complaints, NDA, term sheet accepted, lender list decided, answers, commitments, disbursement confirmed, lender agreement, profile change, agency report). | `regulator.test.ts` DEF-5, `lender.test.ts` DEF-5b; `notifyRole` in `controls/exceptions.ts` | High |
| DEF-4 | SPEC 5.5 rule 7 (no one clears an exception they caused) never fires: no exception records who caused it (`raisedBy` is never set), so the person who records a failed control test can clear their own finding. | `compliance.test.ts` DEF-4 | High |
| DEF-1 | The "Reconciliation breaks" risk indicator is hard-coded to zero, so open breaks never turn it amber or red. | `coo.test.ts` DEF-1; `controls/kri.ts` | Medium |
| DEF-2 | The deal room service returns a borrower's answer to the asking lender before staff release it; only the page hides it. Any export or API built on the service would leak unreleased answers. | `lender.test.ts` DEF-2 | Medium |

Two smaller findings, not counted as defects: a few services check their input or look up the
record before checking permission, so an unauthorised caller learns that the input was malformed or
that a payout id does not exist (`proposeConfigChange`, `approvePayout`). Worth tidying when those
services are next changed. Also, two existing test files depend on running in a set order:
`audit.test.ts` breaks the audit chain on purpose and `controls.test.ts` expects it intact. They pass in
CI's order; with the file order shuffled, the second can fail. The role suites were made
order-independent.

## Checks a person still has to do

These do not lend themselves to automated tests; each role's tester should walk them on staging:

| Role | Manual checks |
|---|---|
| CEO | MIS and KRI screens read clearly to a non-specialist; numbers tie to the finance screen |
| COO | A day's jobs ran on production (Admin, Jobs) once `CRON_SECRET` is set; alert e-mails arrive |
| Operations | Task inbox on a phone; hand-over of a leaver's work (after OPS-1) |
| Technology | Restore from Neon's point-in-time copy; key rotation on staging; headers on the live site |
| Sales | Partner portal on a phone; mandate letter wording reads well to a promoter |
| Credit | Memo PDF layout; scorecard bands against the policy; a hand-worked DSCR |
| Lender | Deal room on a bank's locked-down browser; watermark legible; term sheet wording |
| Borrower | Onboarding on a phone with a slow connection; consent wording is plain |
| Legal | Every agreement text (placeholders today); signature evidence would stand up |
| Compliance | Control register tests per the control-testing runbook; consent register export |
| Regulator | Walk an inspector through one deal end to end using only the auditor seat |

## Fixes (24 December)

| ID | Fix |
|---|---|
| DEF-3 | Migration 0025: signed mandate letters, accepted referral agreements and signed lender agreements are write-once for every session; the term sheet guard no longer lets platform sessions edit the text, and an accepted term sheet cannot change at all. |
| DEF-5 | `notifyRole` finds staff through `app_staff_with_role()`, a database function that returns active platform staff only, so notices raised from outside sessions reach them. |
| DEF-4 | An exception records the person whose action raised it (`raisedBy` defaults to the actor), so SoD rule 7 applies. |
| DEF-1 | The indicator counts open reconciliation breaks. |
| DEF-2 | The lender's deal room returns an answer only after it is released. |

After the fixes: 188 tests in the auth package pass (49 known gaps expected to fail), the Phase 1
gate passes 10 of 10 on a fresh database, and migrating and seeding a second time (as each production
deploy does) works.

## Enhancements built (24 December, evening)

Thirty-eight of the 49 gap cases are now normal tests, because the enhancement each one asked for is
built (see [ENHANCEMENTS.md](ENHANCEMENTS.md), items marked **Built**). The whole auth package now
runs 227 passing tests with 11 gap cases still expected to fail; authz 61, core 11, audit 3. The Phase
1 gate passes 10 of 10 on a fresh database and after upgrading a database seeded at the previous
`main`, with no audit chain breaks.

The 11 gap cases left are the ones that need someone outside the code: India region (TECH-1, REG-1),
real e-sign (LEG-1), the arranger or lending service provider opinion (LEG-3), mobile one-time codes
through an SMS provider (BOR-1), object storage for files (TECH-4), a staging environment (TECH-3),
production start-up checks for the cron secret and error monitoring (COO-1, TECH-5), Hindi (BOR-3) and
watermarking a borrower's own PDF (LEN-1).
