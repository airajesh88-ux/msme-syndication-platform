-- The session guard refreshes sessions and records step-up time; invitation codes use the verification table.
GRANT UPDATE (updated_at, expires_at, mfa_verified_at) ON auth_session TO app_rw;--> statement-breakpoint
CREATE POLICY auth_session_update ON auth_session FOR UPDATE TO app_rw USING (app_is_platform() OR user_id = app_user_id()) WITH CHECK (app_is_platform() OR user_id = app_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_verification TO app_rw;--> statement-breakpoint
ALTER TABLE auth_verification ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY auth_verification_platform ON auth_verification FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());
