-- Security review (Dec 2026): only platform staff contexts may read the admin IP allowlist.
-- It was readable from any signed-in context (USING (true)), which told external users which
-- office networks reach the admin console. Enforcement reads it with the system context, which is platform.
DROP POLICY IF EXISTS ip_allowlist_read ON ip_allowlist;--> statement-breakpoint
CREATE POLICY ip_allowlist_read ON ip_allowlist FOR SELECT TO app_rw USING (app_is_platform());
