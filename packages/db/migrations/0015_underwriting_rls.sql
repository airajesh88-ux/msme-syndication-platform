-- Row-level security for underwriting, collateral and agency work (SPEC 5.1, 6).
GRANT SELECT, INSERT, UPDATE ON financial_statements, spread_mappings, pillar_assessments, fraud_flags, collaterals, field_visits, agency_assignments TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON scores, lender_gaps, attachments TO app_rw;--> statement-breakpoint

-- Staff-only working papers.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['financial_statements','spread_mappings','pillar_assessments','scores','fraud_flags','lender_gaps','field_visits'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_platform', t);
  END LOOP;
END $$;--> statement-breakpoint

-- True when the signed-in agency has open or finished work on the deal.
CREATE OR REPLACE FUNCTION app_agency_assigned(d uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM agency_assignments a WHERE a.deal_id = d AND a.agency_org_id = app_org_id())
$$;--> statement-breakpoint

-- Collateral: staff manage it; the borrower and an assigned agency can read it.
ALTER TABLE collaterals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY collaterals_read ON collaterals FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id() OR app_agency_assigned(deal_id));--> statement-breakpoint
CREATE POLICY collaterals_write ON collaterals FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY collaterals_update ON collaterals FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

-- Assignments: staff manage; an agency sees and answers only its own.
ALTER TABLE agency_assignments ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY agency_assignments_read ON agency_assignments FOR SELECT TO app_rw USING (app_is_platform() OR agency_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY agency_assignments_insert ON agency_assignments FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY agency_assignments_update ON agency_assignments FOR UPDATE TO app_rw USING (app_is_platform() OR agency_org_id = app_org_id()) WITH CHECK (app_is_platform() OR agency_org_id = app_org_id());--> statement-breakpoint

-- An agency may only submit its report: it cannot accept its own work or change the instructions.
CREATE OR REPLACE FUNCTION agency_assignments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT app_is_platform() THEN
    IF OLD.status NOT IN ('assigned','returned') OR NEW.status <> 'submitted'
       OR NEW.instructions IS DISTINCT FROM OLD.instructions OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.deal_id IS DISTINCT FROM OLD.deal_id
       OR NEW.agency_org_id IS DISTINCT FROM OLD.agency_org_id OR NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.due_at IS DISTINCT FROM OLD.due_at THEN
      RAISE EXCEPTION 'an agency can only submit its report on an open assignment' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER agency_assignments_guard BEFORE UPDATE ON agency_assignments FOR EACH ROW EXECUTE FUNCTION agency_assignments_guard();--> statement-breakpoint

-- Attachments: staff see all; an agency adds files only on deals it is assigned to, and sees its own.
ALTER TABLE attachments ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY attachments_read ON attachments FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY attachments_insert ON attachments FOR INSERT TO app_rw WITH CHECK (app_is_platform() OR (org_id = app_org_id() AND app_agency_assigned(deal_id)));--> statement-breakpoint

-- An assigned agency can read the deal it works on (name and amount), nothing else.
CREATE POLICY deals_read_agency ON deals FOR SELECT TO app_rw USING (app_agency_assigned(id));
