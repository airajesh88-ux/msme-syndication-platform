-- Row-level security for lenders (SPEC 5.1, module 3) and the deal-room gate.
GRANT SELECT, INSERT, UPDATE ON lenders, lender_signatories, lender_agreements, lender_profile_versions, deal_room_grants TO app_rw;--> statement-breakpoint

-- Lender-owned records: staff see all; a lender sees and edits only its own.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['lenders','lender_signatories','lender_agreements','lender_profile_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id())', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_rw WITH CHECK (app_is_platform() OR org_id = app_org_id())', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_rw USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id())', t || '_update', t);
  END LOOP;
END $$;--> statement-breakpoint

-- A lender may not change its own status, fee or entity-check result: only staff may.
CREATE OR REPLACE FUNCTION lenders_guard_own_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT app_is_platform() AND (NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'pending_agreement' AND NEW.status = 'active')
      OR NEW.fee_bps IS DISTINCT FROM OLD.fee_bps OR NEW.kyb_status IS DISTINCT FROM OLD.kyb_status AND NEW.kyb_status <> 'not_started'
      OR NEW.code IS DISTINCT FROM OLD.code OR NEW.lender_type IS DISTINCT FROM OLD.lender_type) THEN
    RAISE EXCEPTION 'a lender cannot change its own status, fee or check results' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER lenders_guard_own_update BEFORE UPDATE ON lenders FOR EACH ROW EXECUTE FUNCTION lenders_guard_own_update();--> statement-breakpoint

-- Profile versions are never rewritten: only the decision columns may change, and only on a pending version.
CREATE OR REPLACE FUNCTION lender_profile_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.profile IS DISTINCT FROM OLD.profile OR NEW.version_no IS DISTINCT FROM OLD.version_no OR NEW.lender_id IS DISTINCT FROM OLD.lender_id THEN
    RAISE EXCEPTION 'profile versions cannot be edited; propose a new version' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('superseded','rejected','withdrawn') THEN
    RAISE EXCEPTION 'this profile version is closed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'active' AND OLD.status = 'pending' AND NOT app_is_platform() THEN
    RAISE EXCEPTION 'only a platform checker can make a profile version active' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER lender_profile_versions_immutable BEFORE UPDATE ON lender_profile_versions FOR EACH ROW EXECUTE FUNCTION lender_profile_versions_immutable();--> statement-breakpoint

-- True when the signed-in organisation is a lender that has signed its agreement and is active.
CREATE OR REPLACE FUNCTION app_lender_active() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM lenders l WHERE l.org_id = app_org_id() AND l.status = 'active'
    AND EXISTS (SELECT 1 FROM lender_agreements a WHERE a.lender_id = l.id AND a.status = 'signed'))
$$;--> statement-breakpoint

-- Deal room grants: staff manage them; a lender sees its own only while it is active.
ALTER TABLE deal_room_grants ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY deal_room_grants_read ON deal_room_grants FOR SELECT TO app_rw USING (app_is_platform() OR (lender_org_id = app_org_id() AND app_lender_active()));--> statement-breakpoint
CREATE POLICY deal_room_grants_write ON deal_room_grants FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY deal_room_grants_update ON deal_room_grants FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

-- A lender can read a deal only through a live grant, and only once it has signed its agreement.
CREATE OR REPLACE FUNCTION app_lender_can_see_deal(d uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_lender_active() AND EXISTS (SELECT 1 FROM deal_room_grants g WHERE g.deal_id = d AND g.lender_org_id = app_org_id() AND g.revoked_at IS NULL AND g.expires_at > now())
$$;--> statement-breakpoint
CREATE POLICY deals_read_lender ON deals FOR SELECT TO app_rw USING (app_lender_can_see_deal(id));
