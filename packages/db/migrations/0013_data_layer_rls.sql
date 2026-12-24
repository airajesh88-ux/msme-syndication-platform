-- Row-level security for the data layer (SPEC 5.1, 8). Staff pull, read and key in data; a borrower can read its own figures.
GRANT SELECT, INSERT ON data_points, cross_checks TO app_rw;--> statement-breakpoint
GRANT UPDATE (superseded_at) ON data_points TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON adapter_health TO app_rw;--> statement-breakpoint

ALTER TABLE data_points ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY data_points_read ON data_points FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY data_points_insert ON data_points FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY data_points_update ON data_points FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

ALTER TABLE cross_checks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY cross_checks_platform ON cross_checks FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
ALTER TABLE adapter_health ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY adapter_health_platform ON adapter_health FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

-- A figure's value and source never change once recorded; only its superseded time may be set, once.
CREATE OR REPLACE FUNCTION data_points_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.value IS DISTINCT FROM OLD.value OR NEW.source IS DISTINCT FROM OLD.source OR NEW.field IS DISTINCT FROM OLD.field
     OR NEW.data_pull_id IS DISTINCT FROM OLD.data_pull_id OR NEW.document_version_id IS DISTINCT FROM OLD.document_version_id
     OR (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at) THEN
    RAISE EXCEPTION 'recorded data points cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER data_points_append_only BEFORE UPDATE ON data_points FOR EACH ROW EXECUTE FUNCTION data_points_append_only();
