# External security review, 26 Dec 2026 (main at 8f0503e)

An outside review found no critical issues. Each finding was checked against the code; this records
what changed and what did not, and why.

## Changed
| Finding | Change |
|---|---|
| Delegation limit, org-type check, SoD facts | `memo.approve` checked without the deal amount is now refused. `hasPermissionInActiveOrg` applies the same org-type test as `evaluate`. Every SoD rule lists the facts it reads, and a check that omits one is refused; actions on no single record (payout batch export and download) say so with `noSubject`. Term-change approvals now pass the memo preparer, and change-request rejections pass the target user. |
| Seed fallback password | The published demo password is used only when `APP_ENV` is explicitly `local` or `test`, `NODE_ENV` is not `production` and `DATABASE_URL` is on this machine. Everywhere else `SEED_PASSWORD` is required. |
| Account enumeration | A locked or inactive account gets exactly the answer a wrong password or code gets (401 `INVALID_EMAIL_OR_PASSWORD`, or a silent success for "send me a code"). Refused attempts while locked do not count or extend the lock. |
| Client IP | One helper (`clientIp` in `@msme/config`) everywhere: Vercel's own `x-vercel-forwarded-for` first, otherwise the entry added by the nearest trusted proxy (`TRUSTED_PROXY_HOPS`). |
| getDb() outside auth/db | ESLint now refuses `getDb`/`getPool` imports outside the identity library, migrations, seed and operator scripts, tests and the health probe. |
| Edge, DB TLS, sessions, allowlist, cron | API calls without `Origin` are refused when `Sec-Fetch-Site` says cross-site. Hosted database URLs get `sslmode=verify-full` when they name no mode, and `disable`/`allow` are refused outside local and test. A principal with no membership gets the strictest session rules. The admin IP allowlist is readable from platform contexts only (migration 0035). The cron secret is compared as fixed-length digests. |
| Secret scanning | The CI workflow is no longer exempt as a whole file; only its named throwaway test values are. |
| Target-cloud Terraform (not applied) | Jobs task: own execution role with only `CRON_SECRET`, no task role, secret read inside node rather than on a command line. Secrets Manager interface endpoint. WAF admin rule decodes, normalises and lower-cases the path and also covers `/api/admin`. ALB-log and CloudTrail buckets: explicit encryption, TLS-only policy, versioning, lifecycle. Flow logs record all traffic. Default security group allows nothing. Daily jobs at 02:00 IST, the same as Vercel cron. |
| README region | README said Mumbai; functions run in `iad1` next to the database (decision of 23 Dec in OPEN_QUESTIONS). |

## Not changed, and why
- **Approval limit on committee votes.** The committee exists for amounts above any single approver's limit (`credit.doa_limits.committee_above`); members hold no individual limit. Enforcing one would block every committee vote. The dead code that computed it was removed.
- **FORCE ROW LEVEL SECURITY / separate role for the identity library.** The owner role also runs migrations and the seed, and a separate login role needs a new database user in Neon (an owner step). The lint guard covers the stated risk (business code skipping `withTenant()`) now; the dedicated role is the follow-up when moving off Vercel.
- **Production checks tied to NODE_ENV.** `next build` and `next start` set `NODE_ENV=production` in CI and on staging too, so it does not mean "production". The production deployment's checks already run in `scripts/vercel-build.sh` against `VERCEL_ENV`, not `APP_ENV`. CRON_SECRET stays at a 16-character minimum, with a build warning under 32.
- **FIELD_HASH_KEY required.** When unset it is derived from the encryption key with a separate label (domain separation), and key rotation already refuses to run without it. Requiring it would change existing lookup hashes.
- **Audit export headers and query validation.** `nosniff` is already sent on every path (`next.config`), and `exportAudit` validates the query with Zod.
- **Blob smoke test `|| true`.** Uploads fall back to Postgres by design when the store is unreachable; a storage hiccup should not block a security fix from deploying.
