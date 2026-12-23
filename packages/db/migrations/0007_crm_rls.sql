-- Row-level security and grants for CRM, referral partners and mandate letters (SPEC 5.1, module 1).
GRANT SELECT, INSERT, UPDATE ON referral_partners, referral_agreements, leads, activities, mandate_letters TO app_rw;--> statement-breakpoint

-- Referral partners and agreements: staff see all; a partner sees its own. Only staff create them;
-- the partner updates its agreement when it accepts it.
ALTER TABLE referral_partners ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY referral_partners_read ON referral_partners FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY referral_partners_insert ON referral_partners FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY referral_partners_update ON referral_partners FOR UPDATE TO app_rw
  USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
ALTER TABLE referral_agreements ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY referral_agreements_read ON referral_agreements FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY referral_agreements_insert ON referral_agreements FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY referral_agreements_update ON referral_agreements FOR UPDATE TO app_rw
  USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint

-- Leads: staff see all; a partner sees and creates only leads it referred, and cannot change them after.
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY leads_read ON leads FOR SELECT TO app_rw USING (app_is_platform() OR partner_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY leads_insert ON leads FOR INSERT TO app_rw WITH CHECK (app_is_platform() OR (partner_org_id = app_org_id() AND source = 'partner'));--> statement-breakpoint
CREATE POLICY leads_update ON leads FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

-- Activities: staff only; a private note is visible only to its author.
ALTER TABLE activities ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY activities_read ON activities FOR SELECT TO app_rw USING (app_is_platform() AND (NOT is_private OR created_by = app_user_id()));--> statement-breakpoint
CREATE POLICY activities_insert ON activities FOR INSERT TO app_rw WITH CHECK (app_is_platform() AND created_by = app_user_id());--> statement-breakpoint
CREATE POLICY activities_update ON activities FOR UPDATE TO app_rw USING (app_is_platform() AND created_by = app_user_id()) WITH CHECK (app_is_platform() AND created_by = app_user_id());--> statement-breakpoint

-- Mandate letters: staff create; the borrower reads and signs its own.
ALTER TABLE mandate_letters ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY mandate_letters_read ON mandate_letters FOR SELECT TO app_rw USING (app_is_platform() OR borrower_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY mandate_letters_insert ON mandate_letters FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY mandate_letters_update ON mandate_letters FOR UPDATE TO app_rw
  USING (app_is_platform() OR borrower_org_id = app_org_id()) WITH CHECK (app_is_platform() OR borrower_org_id = app_org_id());
--> statement-breakpoint
-- Lead codes come from a sequence: a partner counting rows would only see its own leads.
CREATE SEQUENCE IF NOT EXISTS lead_code_seq START 1001;--> statement-breakpoint
GRANT USAGE ON SEQUENCE lead_code_seq TO app_rw;
