-- Row-level security, grants and the consent guard for onboarding, consents and documents (SPEC 5.1, 7, 9).
GRANT SELECT, INSERT, UPDATE ON borrower_profiles, persons, consents, documents TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON consent_events, data_pulls, integration_calls, document_versions TO app_rw;--> statement-breakpoint
GRANT UPDATE (scan_status, scan_signature, scanned_at, tamper_flags) ON document_versions TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON file_blobs TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON document_reminders TO app_rw;--> statement-breakpoint

-- Borrower-owned records: staff see all; a borrower sees and edits only its own.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['borrower_profiles','persons','consents','documents','document_versions','consent_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id())', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_rw WITH CHECK (app_is_platform() OR org_id = app_org_id())', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_rw USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id())', t || '_update', t);
  END LOOP;
END $$;--> statement-breakpoint

-- Data pulls are run by staff; the borrower can see which pulls used its consents.
ALTER TABLE data_pulls ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY data_pulls_read ON data_pulls FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY data_pulls_insert ON data_pulls FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint

-- Platform-only tables.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['integration_calls','file_blobs','document_reminders'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_platform', t);
  END LOOP;
END $$;--> statement-breakpoint

-- A data pull is impossible without a current consent for the same organisation, purpose and person.
-- The application checks this too; the trigger is the second line (SPEC 9: database as second line).
CREATE OR REPLACE FUNCTION data_pulls_require_consent() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c consents%ROWTYPE;
BEGIN
  SELECT * INTO c FROM consents WHERE id = NEW.consent_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'data pull refused: consent % does not exist', NEW.consent_id USING ERRCODE = 'check_violation'; END IF;
  IF c.status <> 'active' OR c.expires_at <= now() THEN
    RAISE EXCEPTION 'data pull refused: consent is % or expired', c.status USING ERRCODE = 'check_violation';
  END IF;
  -- A company consent covers company checks and the KYC of its promoters and directors; a person's
  -- bureau check needs that person's own consent.
  IF c.org_id <> NEW.org_id OR c.purpose <> NEW.purpose
     OR (c.subject_person_id IS NOT NULL AND c.subject_person_id IS DISTINCT FROM NEW.subject_person_id)
     OR (NEW.purpose = 'bureau_pull' AND c.subject_person_id IS NULL) THEN
    RAISE EXCEPTION 'data pull refused: consent does not cover this organisation, purpose or person' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER data_pulls_consent_guard BEFORE INSERT ON data_pulls FOR EACH ROW EXECUTE FUNCTION data_pulls_require_consent();--> statement-breakpoint

-- Stored file bytes are write-once: no UPDATE or DELETE grant, and an UPDATE by any role is refused.
CREATE OR REPLACE FUNCTION file_blobs_write_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.write_once THEN RAISE EXCEPTION 'stored files are write-once' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER file_blobs_no_update BEFORE UPDATE ON file_blobs FOR EACH ROW EXECUTE FUNCTION file_blobs_write_once();
