# App review, 28 December 2026

A broad review of main at 23d4446 (live): sign-in and onboarding, route handlers and server actions,
business rules (finance, deal room, memo, monitoring, workflow) and the hosting set-up. No finding
let one organisation read another's files or records (row-level security held everywhere checked).

## Fixed on stabilise/app-review

Sign-in and onboarding
- A wrong authenticator code during step-up or set-up counted twice toward the lockout, so the third wrong code locked the account. Now counts once.
- A borrower's emailed invitation code was used up before the password was checked; a weak password then made the same code fail. Passwords are checked first.
- Code checks (sign-up, invitation, phone) read and wrote the attempt count without a lock, so parallel guesses passed the 3-try limit. Now checked under a row lock; new invitation codes limited to 5 an hour.
- When email cannot be sent (for example Gmail refusing the login, 535), sign-up said "try again in a minute" and still used up the person's hourly tries. Now the try is given back and the message says email is down.
- Every failed email is now reported to the error reporter (Sentry), including sign-in codes and password resets that Better Auth sends in the background, and the SMTP error says what to check for a 535.
- The owner set-up link was lost for 72 hours if its email failed; it is now withdrawn so the next deploy sends a new one. An owner whose admin access was removed is not re-invited.
- Adding a mobile number showed "Something went wrong" when only the notice email failed, though the number was saved.
- There was no way to reset a forgotten password, though screens and emails said to. Added /forgot-password and /reset-password (one-hour, single-use link; sessions signed out). Resets and password changes now follow the sign-up password rules.
- Unexpected errors in the invitation and phone actions are now logged.

Money and credit rules
- Two payout exports at the same moment (a double click, two people) could put the same payouts in two bank files. The export now locks the payouts.
- Covenant tests passed a loss-making borrower (negative EBITDA gave a negative debt to EBITDA, under any maximum) and negative net worth; zero EBITDA showed "no data". These now breach.
- Covenant tests and lender hard filters compared rounded ratios, so DSCR 1.245 passed a minimum of 1.25. They now compare the exact value (screens still show two decimals).
- Allocations could change after the borrower accepted the term sheet. Now refused after acceptance or past lender review, and a term sheet already sent is withdrawn when allocations change.
- SOD-1 checked only who sent the memo for approval, so the person who wrote the memo could approve it if a colleague submitted it. Now everyone who saved a memo version is excluded.
- A task finished after its deadline counted as on time unless the hourly check had run in between. Late is now late in the KRIs.
- Business dates used UTC: from midnight to 05:30 IST a lender confirming today's date was told it was in the future; invoice years and quarter ends turned 5.5 hours late. Now Indian dates.
- Receipts could exceed the amount due, be recorded on a paid invoice or carry a future date.
- The key fact statement rounded the fee half up while the mandate letter and invoice round down, so they could differ by a paisa.
- Deal room amounts typed as text could crash the action or be read wrongly ("1e7").

Permissions and exports
- "Run reconciliation now" had no server-side permission check or audit entry. It now needs recon.run and is audited.
- The consent register, board pack, inspection pack and lender deal pack downloads now need a fresh second factor, as SPEC section 5 asks for exports.
- The consent register and payout file neutralise spreadsheet formulas in names (a borrower could name its company =HYPERLINK(...)).
- The organisation switcher accepts only the person's own organisations.

Hosting and data
- Each production deploy gave back demo roles that staff had removed (seed). Now created only once.
- Failed database queries put their SQL and values (names, emails, phone numbers) into logs, Sentry and job history. Now only the database's reason is kept; PAN and long numbers are also masked in logs.
- The daily cron had no time limit setting and no guard; a cut-off run stayed "running". It now asks for 60 seconds, stops starting jobs after 40, reports skipped jobs, and marks cut-off runs as failed.
- The production build now runs the same settings check the app runs at start-up, so a bad value stops the build instead of the live site.
- Database functions that run with raised rights now use a fixed search path with pg_temp last and are callable by the app role only (migration 0036). Queries give up after 30 seconds.
- The audit chain truncation check no longer skips when the previous run failed.

## Looked at and left as is
- A lender or agency task can be added for any active lender or agency (the tests use it for appetite checks before teasers); it shows the deal code and title.
- Memo policy deviations are worked out from the memo's two-decimal figures (what the committee reads).
- A stored file is not removed if the database step after it fails; files stay private and unreferenced. A clean-up job is a later item.
- Account creation at sign-up and invitation is several steps, not one transaction; a failure part-way asks the person to sign in.
- Invoice numbers run by calendar year (INV-2026-0001); Indian practice is usually the financial year. A change for the owner to decide.
