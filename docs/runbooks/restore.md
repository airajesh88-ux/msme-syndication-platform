# Backup and restore

## What is backed up
- **Database (Neon, PoC).** Neon keeps the database's history for its plan's restore window and can create a branch at any past moment within it. Check the window on the Neon project's settings page; it depends on the plan.
- **Documents and generated files.** In the PoC these live in the database (write-once `file_blobs`), so they are restored with it.
- **Code and configuration.** GitHub (code, migrations, seed) and Vercel (environment variables: keep a copy of each secret in the sealed store, see [break-glass](break-glass.md)).

## Targets (proposed for the PoC; confirm before real data)
- Restore point: no more than 24 hours of lost data (Neon history is continuous, so in practice minutes).
- Time to restore: within 1 hour from the decision to restore.

## Drill (every quarter and after any schema change)
The drill takes a logical backup, restores it into an empty database, compares the row count of every
table and verifies the audit hash chain on the restored copy. CI runs it on every push against the
seeded test database.

```
SOURCE_URL=<database to back up> TARGET_URL=<empty database> scripts/restore-drill.sh
```

Last runs:
| Date | Where | Tables | Rows | Audit events | Result | Time |
|---|---|---|---|---|---|---|
| 24 Dec 2026 | Local copy with synthetic seed | 95 | 1,713 | 593 | Counts match, chain verified | 1 second |

Record each drill as a manual run of the restore control in the controls hub, with this table as evidence.

## Restoring production (Neon)
1. Open a critical exception and decide the restore point (the time just before the problem). Freeze writes: remove `CRON_SECRET` so no job runs, tell staff, borrowers and lenders to stop working, and if needed suspend the organisations in Admin → Organisations so nobody outside can change anything.
2. Neon console → Branches → Create branch from a point in time → choose the time. This creates a copy; the current data is untouched.
3. Check the branch: run `scripts/restore-drill.sh` with the branch as `SOURCE_URL` and a scratch database as target, or at least verify the audit chain on it.
4. Point Vercel's `DATABASE_URL` and `DATABASE_URL_UNPOOLED` at the branch (or make the branch the primary in Neon), redeploy, sign in and check a few deals.
5. Writes made after the restore point are not on the branch. Export them from the old branch first (the audit log shows exactly what changed) and re-enter what is needed.
6. Resume cron, close the exception with the timings.

## After the cloud move
RDS keeps 35 days of point-in-time backups with copies in the Hyderabad region (see `infra/terraform/aws/database.tf`), and documents move to S3 with Object Lock. The same drill script works against RDS.
