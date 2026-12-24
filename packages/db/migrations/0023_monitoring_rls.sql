-- Monitoring and compliance (M12). Lenders that funded a deal keep seeing its submissions and
-- released reports after the deal room grant ends.
CREATE OR REPLACE FUNCTION app_lender_funded(d uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_lender_active() AND EXISTS (SELECT 1 FROM disbursements x WHERE x.deal_id = d AND x.lender_org_id = app_org_id())
$$;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON covenants, monitoring_alerts, watchlist, lender_reports, grievances, screenings TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON borrower_submissions, covenant_tests TO app_rw;--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['covenants','borrower_submissions','covenant_tests','monitoring_alerts','watchlist','lender_reports','grievances','screenings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_platform', t);
  END LOOP;
END $$;--> statement-breakpoint
CREATE POLICY covenants_borrower ON covenants FOR SELECT TO app_rw USING (app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY covenants_lender ON covenants FOR SELECT TO app_rw USING (app_lender_funded(deal_id));--> statement-breakpoint
CREATE POLICY submissions_borrower_read ON borrower_submissions FOR SELECT TO app_rw USING (borrower_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY submissions_borrower_insert ON borrower_submissions FOR INSERT TO app_rw WITH CHECK (borrower_org_id = app_org_id() AND submitted_by = app_user_id() AND app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY submissions_lender ON borrower_submissions FOR SELECT TO app_rw USING (app_lender_funded(deal_id));--> statement-breakpoint
CREATE POLICY covenant_tests_borrower ON covenant_tests FOR SELECT TO app_rw USING (app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY covenant_tests_lender ON covenant_tests FOR SELECT TO app_rw USING (app_lender_funded(deal_id));--> statement-breakpoint
CREATE POLICY lender_reports_lender ON lender_reports FOR SELECT TO app_rw USING (status = 'released' AND app_lender_funded(deal_id));--> statement-breakpoint
CREATE POLICY grievances_own_read ON grievances FOR SELECT TO app_rw USING (org_id = app_org_id());--> statement-breakpoint
CREATE POLICY grievances_own_insert ON grievances FOR INSERT TO app_rw WITH CHECK (org_id = app_org_id() AND raised_by = app_user_id() AND status = 'open' AND escalation_level = 0);--> statement-breakpoint

-- Submissions and test results are never edited; a released report is final.
CREATE OR REPLACE FUNCTION monitoring_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records cannot be changed', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER borrower_submissions_immutable BEFORE UPDATE OR DELETE ON borrower_submissions FOR EACH ROW EXECUTE FUNCTION monitoring_immutable();--> statement-breakpoint
CREATE TRIGGER covenant_tests_immutable BEFORE UPDATE OR DELETE ON covenant_tests FOR EACH ROW EXECUTE FUNCTION monitoring_immutable();--> statement-breakpoint
CREATE OR REPLACE FUNCTION lender_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'released' THEN RAISE EXCEPTION 'A released report cannot be changed' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER lender_reports_guard BEFORE UPDATE OR DELETE ON lender_reports FOR EACH ROW EXECUTE FUNCTION lender_reports_guard();
