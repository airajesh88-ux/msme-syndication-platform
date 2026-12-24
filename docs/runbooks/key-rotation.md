# Key and secret rotation

Rotate every secret once a year, when someone who knew it leaves, and immediately if it may have leaked.

| Secret | Where | Effect of rotating | How |
|---|---|---|---|
| `BETTER_AUTH_SECRET` | Vercel | Signs every user out | Set a new random value (32+ characters) in Vercel, redeploy. Tell users they will need to sign in again |
| `FIELD_ENCRYPTION_KEY` | Vercel | None for users if done as below | The field key rotation below |
| `FIELD_HASH_KEY` | Vercel | Lookups by PAN or account number stop matching until re-hashed | Do not rotate in the PoC; if leaked, plan a re-hash with a migration |
| `SEED_PASSWORD` | Vercel | Synthetic users' password changes on next deploy | Change in Vercel, redeploy |
| `CRON_SECRET` | Vercel | None | Change in Vercel; Vercel Cron picks it up |
| Neon database password | Neon, Vercel integration | Connections with the old password fail | Neon console → Roles → Reset password; the Vercel integration updates `DATABASE_URL`; redeploy |
| Staff authenticators | Each user | That user re-enrols | Admin → Users → Reset second factor |

## Field encryption key rotation
PANs, phone numbers and bank account numbers are encrypted with a fresh data key per value, and each
data key is wrapped by the field key. Rotating re-wraps the data keys; the encrypted values themselves
are not decrypted to text.

1. **Pin the lookup hash key.** If `FIELD_HASH_KEY` is not set in Vercel, it is derived from the old
   field key, and rotating would break lookups. Set it first to the current derived value
   (`node -e "console.log(require('crypto').createHmac('sha256', process.argv[1]).update('field-lookup-hash').digest('hex'))" "<current FIELD_ENCRYPTION_KEY>"`,
   run on a trusted laptop), redeploy, and check that a PAN lookup still works.
2. **Add the new key alongside the old.** In Vercel set:
   - `FIELD_ENCRYPTION_KEY` = a new key (`openssl rand -base64 32`)
   - `FIELD_ENCRYPTION_KEY_ID` = `local-v2` (the next number)
   - `FIELD_ENCRYPTION_PREVIOUS_KEYS` = `local-v1=<old key>`
   Redeploy. New values use the new key; old values are still readable.
3. **Re-wrap everything.** From a trusted laptop with the same variables and the production `DATABASE_URL`:
   `pnpm --filter @msme/auth exec tsx scripts/rotate-field-key.ts --dry-run`, then without `--dry-run`.
   It reports the count per column and writes an audit event `security.field_key_rotated`.
4. **Check** with `--dry-run` again: every pending count is 0.
5. **Remove the old key**: delete `FIELD_ENCRYPTION_PREVIOUS_KEYS` in Vercel and redeploy. Destroy every copy of the old key.

Drill on 24 Dec 2026 (local synthetic copy): 7 values re-wrapped in about 2 seconds, then all
decrypted with the new key alone.

After the cloud move, AWS KMS holds the field key (`infra/terraform/aws/kms_secrets.tf`) and rotates
its key material yearly by itself; the same re-wrap step moves values between KMS keys if ever needed.
