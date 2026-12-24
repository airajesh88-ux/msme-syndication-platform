CREATE TABLE "covenant_waivers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"alert_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'awaiting_lenders' NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "covenant_waivers_status_chk" CHECK ("covenant_waivers"."status" in ('awaiting_lenders','approved','refused'))
);
--> statement-breakpoint
CREATE TABLE "waiver_consents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"waiver_id" uuid NOT NULL,
	"lender_org_id" uuid NOT NULL,
	"decision" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "waiver_consents_decision_chk" CHECK ("waiver_consents"."decision" in ('pending','consent','refuse'))
);
--> statement-breakpoint
ALTER TABLE "covenant_waivers" ADD CONSTRAINT "covenant_waivers_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "covenant_waivers" ADD CONSTRAINT "covenant_waivers_alert_id_monitoring_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."monitoring_alerts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiver_consents" ADD CONSTRAINT "waiver_consents_waiver_id_covenant_waivers_id_fk" FOREIGN KEY ("waiver_id") REFERENCES "public"."covenant_waivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiver_consents" ADD CONSTRAINT "waiver_consents_lender_org_id_organizations_id_fk" FOREIGN KEY ("lender_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "covenant_waivers_deal_idx" ON "covenant_waivers" USING btree ("deal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "waiver_consents_once" ON "waiver_consents" USING btree ("waiver_id","lender_org_id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON covenant_waivers TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON waiver_consents TO app_rw;--> statement-breakpoint
ALTER TABLE covenant_waivers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE waiver_consents ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY covenant_waivers_platform ON covenant_waivers FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
-- A lender reads a waiver it has been asked to decide.
CREATE POLICY covenant_waivers_lender_read ON covenant_waivers FOR SELECT TO app_rw USING (EXISTS (SELECT 1 FROM waiver_consents c WHERE c.waiver_id = covenant_waivers.id AND c.lender_org_id = app_org_id()));--> statement-breakpoint
CREATE POLICY waiver_consents_platform ON waiver_consents FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY waiver_consents_lender_read ON waiver_consents FOR SELECT TO app_rw USING (lender_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY waiver_consents_lender_decide ON waiver_consents FOR UPDATE TO app_rw USING (lender_org_id = app_org_id() AND decision = 'pending') WITH CHECK (lender_org_id = app_org_id() AND decision IN ('consent','refuse') AND decided_by = app_user_id());
