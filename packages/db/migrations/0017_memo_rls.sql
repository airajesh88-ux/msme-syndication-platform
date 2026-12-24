-- Credit memo and approvals are staff working papers (SPEC 5.1, 6.3).
GRANT SELECT, INSERT ON memo_versions, memo_decisions, committee_votes TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON committee_meetings TO app_rw;--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['memo_versions','memo_decisions','committee_meetings','committee_votes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_platform', t);
  END LOOP;
END $$;--> statement-breakpoint

-- Memo versions, decisions and votes are never changed after they are written.
CREATE OR REPLACE FUNCTION memo_records_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records cannot be changed', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER memo_versions_immutable BEFORE UPDATE OR DELETE ON memo_versions FOR EACH ROW EXECUTE FUNCTION memo_records_immutable();--> statement-breakpoint
CREATE TRIGGER memo_decisions_immutable BEFORE UPDATE OR DELETE ON memo_decisions FOR EACH ROW EXECUTE FUNCTION memo_records_immutable();--> statement-breakpoint
CREATE TRIGGER committee_votes_immutable BEFORE UPDATE OR DELETE ON committee_votes FOR EACH ROW EXECUTE FUNCTION memo_records_immutable();
