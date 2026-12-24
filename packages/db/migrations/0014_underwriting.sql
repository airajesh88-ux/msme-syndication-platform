CREATE TABLE "agency_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"agency_org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"collateral_id" uuid,
	"instructions" text NOT NULL,
	"status" text DEFAULT 'assigned' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"report_attachment_id" uuid,
	"findings" jsonb,
	"submitted_by" uuid,
	"submitted_at" timestamp with time zone,
	"decided_by" uuid,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"storage_key" text NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"scan_status" text NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"taken_at" timestamp with time zone,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collaterals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" uuid NOT NULL,
	"security_type" text NOT NULL,
	"description" text NOT NULL,
	"owner_name" text NOT NULL,
	"location" text,
	"market_value_paise" bigint NOT NULL,
	"valued_on" text,
	"valuation_source" text DEFAULT 'declared' NOT NULL,
	"title_status" text DEFAULT 'not_checked' NOT NULL,
	"encumbrance" text,
	"insurer" text,
	"sum_insured_paise" bigint,
	"insurance_expiry" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "collaterals_value_chk" CHECK ("collaterals"."market_value_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "field_visits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"visited_on" text NOT NULL,
	"visitor_id" uuid NOT NULL,
	"observations" text NOT NULL,
	"checklist" jsonb NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"photo_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "financial_statements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" uuid NOT NULL,
	"fiscal_year" text NOT NULL,
	"lines" jsonb NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "fraud_flags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"code" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"detail" jsonb,
	"status" text DEFAULT 'open' NOT NULL,
	"cleared_by" uuid,
	"clear_note" text,
	"cleared_at" timestamp with time zone,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lender_gaps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"lender_id" uuid NOT NULL,
	"profile_version_id" uuid NOT NULL,
	"result" text NOT NULL,
	"hard_fails" jsonb NOT NULL,
	"soft_gaps" jsonb NOT NULL,
	"security_cover" double precision,
	"ran_by" uuid,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pillar_assessments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"pillar_key" text NOT NULL,
	"answers" jsonb NOT NULL,
	"rating" integer NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "pillar_rating_chk" CHECK ("pillar_assessments"."rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"role" text NOT NULL,
	"scorecard_key" text NOT NULL,
	"config_version_id" uuid,
	"config_version_no" integer,
	"inputs" jsonb NOT NULL,
	"breakdown" jsonb NOT NULL,
	"total" double precision NOT NULL,
	"grade" text NOT NULL,
	"computed_by" uuid,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spread_mappings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"source_label" text NOT NULL,
	"standard_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "tenor_months" integer;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "sector" text;--> statement-breakpoint
ALTER TABLE "agency_assignments" ADD CONSTRAINT "agency_assignments_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_assignments" ADD CONSTRAINT "agency_assignments_agency_org_id_organizations_id_fk" FOREIGN KEY ("agency_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_assignments" ADD CONSTRAINT "agency_assignments_collateral_id_collaterals_id_fk" FOREIGN KEY ("collateral_id") REFERENCES "public"."collaterals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_assignments" ADD CONSTRAINT "agency_assignments_report_attachment_id_attachments_id_fk" FOREIGN KEY ("report_attachment_id") REFERENCES "public"."attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collaterals" ADD CONSTRAINT "collaterals_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collaterals" ADD CONSTRAINT "collaterals_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_statements" ADD CONSTRAINT "financial_statements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_statements" ADD CONSTRAINT "financial_statements_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD CONSTRAINT "fraud_flags_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_gaps" ADD CONSTRAINT "lender_gaps_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_gaps" ADD CONSTRAINT "lender_gaps_lender_id_lenders_id_fk" FOREIGN KEY ("lender_id") REFERENCES "public"."lenders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_gaps" ADD CONSTRAINT "lender_gaps_profile_version_id_lender_profile_versions_id_fk" FOREIGN KEY ("profile_version_id") REFERENCES "public"."lender_profile_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pillar_assessments" ADD CONSTRAINT "pillar_assessments_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spread_mappings" ADD CONSTRAINT "spread_mappings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_assignments_agency_idx" ON "agency_assignments" USING btree ("agency_org_id","status");--> statement-breakpoint
CREATE INDEX "agency_assignments_deal_idx" ON "agency_assignments" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "attachments_deal_idx" ON "attachments" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "collaterals_deal_idx" ON "collaterals" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "field_visits_deal_idx" ON "field_visits" USING btree ("deal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_statements_deal_year" ON "financial_statements" USING btree ("deal_id","fiscal_year");--> statement-breakpoint
CREATE UNIQUE INDEX "fraud_flags_open_once" ON "fraud_flags" USING btree ("deal_id","code") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "lender_gaps_deal_idx" ON "lender_gaps" USING btree ("deal_id","ran_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pillar_assessments_deal_pillar" ON "pillar_assessments" USING btree ("deal_id","pillar_key");--> statement-breakpoint
CREATE INDEX "scores_deal_idx" ON "scores" USING btree ("deal_id","computed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "spread_mappings_org_label" ON "spread_mappings" USING btree ("org_id","source_label");