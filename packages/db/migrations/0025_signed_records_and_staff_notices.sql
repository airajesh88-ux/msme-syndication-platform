-- Role review defects DEF-3 and DEF-5 (docs/review/TEST_REPORT.md).

-- DEF-3: signed records are write-once for every session, platform included (SPEC 7 and 9).
-- A signed mandate letter, an accepted referral agreement and a signed lender agreement cannot change.
CREATE OR REPLACE FUNCTION signed_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = TG_ARGV[0] THEN
    RAISE EXCEPTION '% is write-once once %', TG_TABLE_NAME, TG_ARGV[0] USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER mandate_letters_signed_guard BEFORE UPDATE ON mandate_letters FOR EACH ROW EXECUTE FUNCTION signed_record_guard('signed');--> statement-breakpoint
CREATE TRIGGER referral_agreements_accepted_guard BEFORE UPDATE ON referral_agreements FOR EACH ROW EXECUTE FUNCTION signed_record_guard('accepted');--> statement-breakpoint
CREATE TRIGGER lender_agreements_signed_guard BEFORE UPDATE ON lender_agreements FOR EACH ROW EXECUTE FUNCTION signed_record_guard('signed');--> statement-breakpoint

-- Term sheets: the text, fingerprint, allocations and version never change after issue, for anyone;
-- an accepted term sheet does not change at all. (The old guard let every platform session through.)
CREATE OR REPLACE FUNCTION term_sheets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.body <> OLD.body OR NEW.sha256 <> OLD.sha256 OR NEW.allocations <> OLD.allocations OR NEW.version_no <> OLD.version_no THEN
    RAISE EXCEPTION 'A term sheet cannot be edited after it is issued' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'accepted' THEN
    RAISE EXCEPTION 'An accepted term sheet is write-once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint

-- DEF-5: notices to staff roles raised from a borrower, lender, partner or agency session found no
-- recipients, because row-level security hides staff accounts from those sessions. This function
-- returns only active platform staff in a role (id, email, name) for the notification hub.
CREATE OR REPLACE FUNCTION app_staff_with_role(p_role text) RETURNS TABLE (id uuid, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.email, u.name
  FROM memberships m
  JOIN auth_user u ON u.id = m.user_id
  JOIN organizations o ON o.id = m.org_id
  WHERE m.role_key = p_role AND m.status = 'active' AND o.type = 'platform' AND o.status = 'active' AND u.status = 'active'
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_with_role(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_with_role(text) TO app_rw;
