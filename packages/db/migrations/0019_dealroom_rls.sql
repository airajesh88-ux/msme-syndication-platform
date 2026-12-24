-- Matching and deal room (SPEC 6.4). Lenders see their own list entry (the anonymous teaser) and,
-- once the NDA is signed, the deal room. Borrowers approve their own deal's lender list.
CREATE OR REPLACE FUNCTION app_borrower_owns_deal(d uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM deals WHERE id = d AND borrower_org_id = app_org_id())
$$;--> statement-breakpoint

GRANT SELECT, INSERT ON match_runs TO app_rw;--> statement-breakpoint
ALTER TABLE match_runs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY match_runs_platform ON match_runs FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON deal_lenders TO app_rw;--> statement-breakpoint
ALTER TABLE deal_lenders ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY deal_lenders_platform ON deal_lenders FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
-- A lender sees its entry only once the teaser has gone to it.
CREATE POLICY deal_lenders_lender_read ON deal_lenders FOR SELECT TO app_rw USING (lender_org_id = app_org_id() AND status IN ('teaser_sent','nda_signed','declined','dropped'));--> statement-breakpoint
CREATE POLICY deal_lenders_lender_update ON deal_lenders FOR UPDATE TO app_rw USING (lender_org_id = app_org_id() AND status IN ('teaser_sent','nda_signed')) WITH CHECK (lender_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY deal_lenders_borrower_read ON deal_lenders FOR SELECT TO app_rw USING (app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY deal_lenders_borrower_update ON deal_lenders FOR UPDATE TO app_rw USING (app_borrower_owns_deal(deal_id) AND status = 'shortlisted') WITH CHECK (app_borrower_owns_deal(deal_id));--> statement-breakpoint

-- Outside the platform, only these changes are possible: the borrower approves or excludes a
-- shortlisted lender; the lender signs the NDA it was sent, or declines.
CREATE OR REPLACE FUNCTION deal_lenders_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app_is_platform() THEN RETURN NEW; END IF;
  IF NEW.deal_id <> OLD.deal_id OR NEW.lender_id <> OLD.lender_id OR NEW.lender_org_id <> OLD.lender_org_id OR NEW.round <> OLD.round
     OR NEW.rank IS DISTINCT FROM OLD.rank OR NEW.score IS DISTINCT FROM OLD.score OR NEW.teaser IS DISTINCT FROM OLD.teaser
     OR NEW.nda_body IS DISTINCT FROM OLD.nda_body OR NEW.nda_sha256 IS DISTINCT FROM OLD.nda_sha256 OR NEW.grant_days <> OLD.grant_days THEN
    RAISE EXCEPTION 'Only the arranger can change a lender''s place on the list' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'shortlisted' AND NEW.status IN ('borrower_approved','borrower_excluded') AND NEW.lender_org_id <> app_org_id() THEN
    RETURN NEW;
  END IF;
  IF NEW.lender_org_id = app_org_id() AND OLD.status = 'teaser_sent' AND NEW.status = 'nda_signed' AND NEW.nda_signed_by = app_user_id() THEN
    RETURN NEW;
  END IF;
  IF NEW.lender_org_id = app_org_id() AND OLD.status IN ('teaser_sent','nda_signed') AND NEW.status = 'declined' AND coalesce(length(NEW.declined_reason), 0) >= 5 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'This change to the lender list is not allowed' USING ERRCODE = 'check_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER deal_lenders_guard BEFORE UPDATE ON deal_lenders FOR EACH ROW EXECUTE FUNCTION deal_lenders_guard();--> statement-breakpoint

-- Signing the NDA opens a time-limited deal room grant, so access cannot exist without a signed NDA.
CREATE OR REPLACE FUNCTION deal_lenders_open_room() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'nda_signed' AND OLD.status = 'teaser_sent' THEN
    INSERT INTO deal_room_grants (id, deal_id, lender_org_id, expires_at, granted_by, created_by)
    VALUES (gen_random_uuid(), NEW.deal_id, NEW.lender_org_id, now() + make_interval(days => NEW.grant_days), NEW.nda_signed_by, NEW.nda_signed_by);
  END IF;
  IF NEW.status IN ('declined','dropped') AND OLD.status = 'nda_signed' THEN
    UPDATE deal_room_grants SET revoked_at = now() WHERE deal_id = NEW.deal_id AND lender_org_id = NEW.lender_org_id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER deal_lenders_open_room AFTER UPDATE ON deal_lenders FOR EACH ROW EXECUTE FUNCTION deal_lenders_open_room();--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON deal_room_items TO app_rw;--> statement-breakpoint
ALTER TABLE deal_room_items ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY deal_room_items_platform ON deal_room_items FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY deal_room_items_lender ON deal_room_items FOR SELECT TO app_rw USING (removed_at IS NULL AND app_lender_can_see_deal(deal_id));--> statement-breakpoint

GRANT SELECT, INSERT ON deal_views TO app_rw;--> statement-breakpoint
ALTER TABLE deal_views ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY deal_views_platform ON deal_views FOR SELECT TO app_rw USING (app_is_platform());--> statement-breakpoint
CREATE POLICY deal_views_platform_insert ON deal_views FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY deal_views_lender_read ON deal_views FOR SELECT TO app_rw USING (lender_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY deal_views_lender_insert ON deal_views FOR INSERT TO app_rw WITH CHECK (lender_org_id = app_org_id() AND user_id = app_user_id() AND (action = 'view_teaser' OR app_lender_can_see_deal(deal_id)));--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON deal_questions TO app_rw;--> statement-breakpoint
ALTER TABLE deal_questions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY deal_questions_platform ON deal_questions FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY deal_questions_lender_read ON deal_questions FOR SELECT TO app_rw USING (app_lender_can_see_deal(deal_id) AND (lender_org_id = app_org_id() OR status = 'released'));--> statement-breakpoint
CREATE POLICY deal_questions_lender_insert ON deal_questions FOR INSERT TO app_rw WITH CHECK (lender_org_id = app_org_id() AND asked_by = app_user_id() AND status = 'open' AND answer IS NULL AND app_lender_can_see_deal(deal_id));--> statement-breakpoint
CREATE POLICY deal_questions_borrower_read ON deal_questions FOR SELECT TO app_rw USING (app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY deal_questions_borrower_update ON deal_questions FOR UPDATE TO app_rw USING (app_borrower_owns_deal(deal_id) AND status = 'open') WITH CHECK (app_borrower_owns_deal(deal_id) AND status = 'answered' AND answered_by = app_user_id());--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON commitments TO app_rw;--> statement-breakpoint
ALTER TABLE commitments ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY commitments_platform ON commitments FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY commitments_lender_read ON commitments FOR SELECT TO app_rw USING (lender_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY commitments_lender_insert ON commitments FOR INSERT TO app_rw WITH CHECK (lender_org_id = app_org_id() AND allocated_paise IS NULL AND app_lender_can_see_deal(deal_id));--> statement-breakpoint
CREATE POLICY commitments_lender_update ON commitments FOR UPDATE TO app_rw USING (lender_org_id = app_org_id() AND app_lender_can_see_deal(deal_id)) WITH CHECK (lender_org_id = app_org_id());--> statement-breakpoint
-- A lender cannot set its own allocation.
CREATE OR REPLACE FUNCTION commitments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app_is_platform() THEN RETURN NEW; END IF;
  IF NEW.allocated_paise IS DISTINCT FROM OLD.allocated_paise OR NEW.allocated_by IS DISTINCT FROM OLD.allocated_by OR NEW.deal_id <> OLD.deal_id OR NEW.lender_id <> OLD.lender_id THEN
    RAISE EXCEPTION 'Only the arranger allocates' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER commitments_guard BEFORE UPDATE ON commitments FOR EACH ROW EXECUTE FUNCTION commitments_guard();--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON term_sheets TO app_rw;--> statement-breakpoint
ALTER TABLE term_sheets ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY term_sheets_platform ON term_sheets FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY term_sheets_lender ON term_sheets FOR SELECT TO app_rw USING (app_lender_can_see_deal(deal_id));--> statement-breakpoint
CREATE POLICY term_sheets_borrower_read ON term_sheets FOR SELECT TO app_rw USING (app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY term_sheets_borrower_accept ON term_sheets FOR UPDATE TO app_rw USING (app_borrower_owns_deal(deal_id) AND status = 'issued') WITH CHECK (app_borrower_owns_deal(deal_id) AND status = 'accepted' AND accepted_by = app_user_id());--> statement-breakpoint
CREATE OR REPLACE FUNCTION term_sheets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app_is_platform() THEN RETURN NEW; END IF;
  IF NEW.body <> OLD.body OR NEW.sha256 <> OLD.sha256 OR NEW.allocations <> OLD.allocations OR NEW.version_no <> OLD.version_no THEN
    RAISE EXCEPTION 'A term sheet cannot be edited after it is issued' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER term_sheets_guard BEFORE UPDATE ON term_sheets FOR EACH ROW EXECUTE FUNCTION term_sheets_guard();
