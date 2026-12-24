-- Closing, fees and money controls (SPEC 6.5). Staff run them; lenders confirm their own
-- disbursements; borrowers read their own deal's conditions and invoices.
GRANT SELECT, INSERT, UPDATE ON closing_conditions, invoices, payees, bank_accounts, payouts, recon_breaks TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON disbursements, receipts, payout_batches, recon_runs TO app_rw;--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['closing_conditions','disbursements','invoices','receipts','payees','bank_accounts','payouts','payout_batches','recon_runs','recon_breaks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_platform', t);
  END LOOP;
END $$;--> statement-breakpoint
CREATE POLICY closing_conditions_borrower ON closing_conditions FOR SELECT TO app_rw USING (app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY closing_conditions_lender ON closing_conditions FOR SELECT TO app_rw USING (app_lender_can_see_deal(deal_id) AND (lender_org_id IS NULL OR lender_org_id = app_org_id()));--> statement-breakpoint
CREATE POLICY disbursements_lender_read ON disbursements FOR SELECT TO app_rw USING (lender_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY disbursements_lender_insert ON disbursements FOR INSERT TO app_rw WITH CHECK (lender_org_id = app_org_id() AND confirmed_by = app_user_id() AND app_lender_can_see_deal(deal_id));--> statement-breakpoint
CREATE POLICY invoices_borrower ON invoices FOR SELECT TO app_rw USING (borrower_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY receipts_borrower ON receipts FOR SELECT TO app_rw USING (EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id AND i.borrower_org_id = app_org_id()));--> statement-breakpoint

-- Invoices, receipts, disbursement confirmations and batch files are never edited; an invoice
-- may only move to paid or cancelled.
CREATE OR REPLACE FUNCTION finance_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records cannot be changed', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER disbursements_immutable BEFORE UPDATE OR DELETE ON disbursements FOR EACH ROW EXECUTE FUNCTION finance_immutable();--> statement-breakpoint
CREATE TRIGGER receipts_immutable BEFORE UPDATE OR DELETE ON receipts FOR EACH ROW EXECUTE FUNCTION finance_immutable();--> statement-breakpoint
CREATE TRIGGER payout_batches_immutable BEFORE UPDATE OR DELETE ON payout_batches FOR EACH ROW EXECUTE FUNCTION finance_immutable();--> statement-breakpoint
CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.total_paise <> OLD.total_paise OR NEW.base_paise <> OLD.base_paise OR NEW.gst_paise <> OLD.gst_paise OR NEW.body <> OLD.body OR NEW.invoice_no <> OLD.invoice_no THEN
    RAISE EXCEPTION 'An issued invoice cannot be changed; cancel it and issue a new one' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER invoices_guard BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_guard();--> statement-breakpoint

-- A payout's amount, payee and account are fixed once created; it cannot be approved by its maker.
CREATE OR REPLACE FUNCTION payouts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.gross_paise <> OLD.gross_paise OR NEW.net_paise <> OLD.net_paise OR NEW.tds_paise <> OLD.tds_paise OR NEW.payee_id <> OLD.payee_id OR NEW.bank_account_id <> OLD.bank_account_id OR NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'A payout cannot be changed after it is created' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.approvals) a WHERE (a->>'userId')::uuid = NEW.created_by) THEN
    RAISE EXCEPTION 'payout_checker_not_maker' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER payouts_guard BEFORE UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_guard();
