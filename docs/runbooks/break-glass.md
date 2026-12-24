# Break-glass access

Emergency access for when normal sign-in or roles cannot fix a SEV-1 incident: for example every
platform admin is locked out, the identity settings are broken, or a fix needs direct database access.

## Principles
- Used only for a SEV-1 incident with an open critical exception, never for convenience.
- Two people: one acts, one watches and records. Neither may be the person whose account is affected.
- Every action is written down as it happens, and reviewed by risk and compliance afterwards.

## The break-glass paths
| Need | Path | Who holds it |
|---|---|---|
| Restore admin access in the app | Run `pnpm --filter @msme/auth seed` against production from a trusted laptop (re-applies the synthetic users' password from `SEED_PASSWORD` and the role matrix); for a real admin, the second admin re-enables or resets them in Admin → Users | Platform admin with the Vercel environment |
| Direct database access | Neon console → SQL editor as the owner role (bypasses row-level security). Prefer a read-only role for investigation | Neon account owner |
| Hosting | Vercel account owner (deploy, roll back, change environment variables) | Founder and one deputy |
| GitHub | Repository admin (revert commits, rotate deploy keys) | Founder and one deputy |

## Steps
1. Open or confirm the critical exception and write "break-glass" and the reason in it.
2. The second person joins (call or screen share) before anything is done.
3. Do the minimum change. In the database, wrap changes in a transaction and record the exact SQL in the exception.
4. Writes made directly in the database bypass the app's audit log, so add an audit note afterwards through the app (the exception's notes) describing each change, and keep the SQL.
5. Afterwards: rotate any secret that was shown on screen ([key rotation](key-rotation.md)); revoke temporary access; verify the audit chain; risk and compliance reviews and closes the exception.

## Before real data
Move break-glass credentials to a sealed store (for example a password manager vault with two-person access), test the path once a quarter, and record each test as a manual run of control ACC-01.
