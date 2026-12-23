-- Restricted application role, row-level security and grants (SPEC 5.1, 7).
-- The app connects as the database owner and switches to app_rw inside every
-- business transaction (withTenant), so RLS policies and grants always apply.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw NOLOGIN NOBYPASSRLS;
  END IF;
END $$;--> statement-breakpoint
GRANT app_rw TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO app_rw;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_is_platform() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.platform', true), 'off') = 'on' $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_org_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;--> statement-breakpoint

-- Tenant tables ---------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON organizations, memberships, invitations, change_requests, feature_flags TO app_rw;--> statement-breakpoint
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY organizations_read ON organizations FOR SELECT TO app_rw
  USING (app_is_platform() OR id = app_org_id()
         OR id IN (SELECT m.org_id FROM memberships m WHERE m.user_id = app_user_id() AND m.status = 'active'));--> statement-breakpoint
CREATE POLICY organizations_write ON organizations FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY organizations_update ON organizations FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY memberships_read ON memberships FOR SELECT TO app_rw
  USING (app_is_platform() OR org_id = app_org_id() OR user_id = app_user_id());--> statement-breakpoint
CREATE POLICY memberships_insert ON memberships FOR INSERT TO app_rw WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY memberships_update ON memberships FOR UPDATE TO app_rw
  USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY invitations_all ON invitations FOR ALL TO app_rw
  USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint

ALTER TABLE change_requests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY change_requests_all ON change_requests FOR ALL TO app_rw
  USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint

ALTER TABLE feature_flags ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY feature_flags_read ON feature_flags FOR SELECT TO app_rw
  USING (app_is_platform() OR org_id IS NULL OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY feature_flags_write ON feature_flags FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY feature_flags_update ON feature_flags FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

-- Reference and configuration tables: readable by all signed-in contexts, written by platform only
GRANT SELECT, INSERT, UPDATE, DELETE ON roles, permissions, role_permissions, config_items, config_versions, ip_allowlist TO app_rw;--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['roles','permissions','role_permissions','config_items','config_versions','ip_allowlist'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_rw USING (true)', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_rw WITH CHECK (app_is_platform())', t || '_ins', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_upd', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_rw USING (app_is_platform())', t || '_del', t);
  END LOOP;
END $$;--> statement-breakpoint

-- Platform-only operational tables
GRANT SELECT, INSERT, UPDATE ON job_runs, exceptions, view_as_grants, break_glass_events TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON dev_outbox TO app_rw;--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['job_runs','exceptions','view_as_grants','break_glass_events','dev_outbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_platform', t);
  END LOOP;
END $$;--> statement-breakpoint
-- Notifications to external users are written from their own context (e.g. sign-in codes)
CREATE POLICY dev_outbox_insert_any ON dev_outbox FOR INSERT TO app_rw WITH CHECK (true);--> statement-breakpoint

-- Audit log: append-only --------------------------------------------------------
GRANT SELECT, INSERT ON audit_events, data_access_events TO app_rw;--> statement-breakpoint
GRANT USAGE ON SEQUENCE audit_events_seq_seq TO app_rw;--> statement-breakpoint
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY audit_events_insert ON audit_events FOR INSERT TO app_rw WITH CHECK (true);--> statement-breakpoint
CREATE POLICY audit_events_read ON audit_events FOR SELECT TO app_rw
  USING (app_is_platform() OR actor_org_id = app_org_id());--> statement-breakpoint
ALTER TABLE data_access_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY data_access_insert ON data_access_events FOR INSERT TO app_rw WITH CHECK (true);--> statement-breakpoint
CREATE POLICY data_access_read ON data_access_events FOR SELECT TO app_rw USING (app_is_platform());--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.audit_maintenance', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'audit_events is append-only';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_immutable();--> statement-breakpoint

-- Identity tables: owned by Better Auth (owner connection). The app role gets the
-- narrow access the admin console needs, scoped by RLS.
GRANT SELECT, UPDATE ON auth_user TO app_rw;--> statement-breakpoint
GRANT SELECT, DELETE ON auth_session, auth_two_factor, auth_passkey TO app_rw;--> statement-breakpoint
ALTER TABLE auth_user ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY auth_user_read ON auth_user FOR SELECT TO app_rw
  USING (app_is_platform() OR id = app_user_id()
         OR id IN (SELECT m.user_id FROM memberships m WHERE m.org_id = app_org_id()));--> statement-breakpoint
CREATE POLICY auth_user_update ON auth_user FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['auth_session','auth_two_factor','auth_passkey'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_rw USING (app_is_platform() OR user_id = app_user_id())', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_rw USING (app_is_platform() OR user_id = app_user_id())', t || '_del', t);
  END LOOP;
END $$;
