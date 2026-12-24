CREATE TABLE "borrower_submissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"borrower_org_id" uuid NOT NULL,
	"period" text NOT NULL,
	"kind" text DEFAULT 'quarterly_financials' NOT NULL,
	"figures" jsonb NOT NULL,
	"note" text,
	"submitted_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "covenant_tests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"covenant_id" uuid NOT NULL,
	"deal_id" uuid NOT NULL,
	"period" text NOT NULL,
	"value" double precision,
	"result" text NOT NULL,
	"submission_id" uuid,
	"alert_id" uuid,
	"tested_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "covenants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"operator" text NOT NULL,
	"threshold" double precision NOT NULL,
	"frequency" text DEFAULT 'quarterly' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "covenants_operator" CHECK ("covenants"."operator" in ('min','max'))
);
--> statement-breakpoint
CREATE TABLE "grievances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"org_id" uuid NOT NULL,
	"raised_by" uuid NOT NULL,
	"deal_id" uuid,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"escalation_level" integer DEFAULT 0 NOT NULL,
	"escalated_at" timestamp with time zone,
	"resolution" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grievances_ref_unique" UNIQUE("ref"),
	CONSTRAINT "grievances_status" CHECK ("grievances"."status" in ('open','in_progress','escalated','resolved'))
);
--> statement-breakpoint
CREATE TABLE "lender_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"period" text NOT NULL,
	"body" text NOT NULL,
	"sha256" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_by" uuid,
	"released_at" timestamp with time zone,
	CONSTRAINT "lender_reports_releaser" CHECK ("lender_reports"."released_by" is null or "lender_reports"."released_by" <> "lender_reports"."prepared_by")
);
--> statement-breakpoint
CREATE TABLE "monitoring_alerts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_by" uuid,
	"closed_note" text,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "screenings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"name" text NOT NULL,
	"lists" jsonb NOT NULL,
	"result" text NOT NULL,
	"matches" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"review_status" text DEFAULT 'not_needed' NOT NULL,
	"reviewed_by" uuid,
	"review_note" text,
	"reviewed_at" timestamp with time zone,
	"screened_by" uuid,
	"screened_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watchlist" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"review_due" text NOT NULL,
	"removed_by" uuid,
	"removed_note" text,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "borrower_submissions" ADD CONSTRAINT "borrower_submissions_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "borrower_submissions" ADD CONSTRAINT "borrower_submissions_borrower_org_id_organizations_id_fk" FOREIGN KEY ("borrower_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "covenant_tests" ADD CONSTRAINT "covenant_tests_covenant_id_covenants_id_fk" FOREIGN KEY ("covenant_id") REFERENCES "public"."covenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "covenant_tests" ADD CONSTRAINT "covenant_tests_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "covenants" ADD CONSTRAINT "covenants_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_reports" ADD CONSTRAINT "lender_reports_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screenings" ADD CONSTRAINT "screenings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watchlist" ADD CONSTRAINT "watchlist_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "borrower_submissions_once" ON "borrower_submissions" USING btree ("deal_id","period","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "covenant_tests_once" ON "covenant_tests" USING btree ("covenant_id","period");--> statement-breakpoint
CREATE INDEX "grievances_status_idx" ON "grievances" USING btree ("status","due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "lender_reports_once" ON "lender_reports" USING btree ("deal_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "monitoring_alerts_open_once" ON "monitoring_alerts" USING btree ("dedupe_key") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "monitoring_alerts_deal_idx" ON "monitoring_alerts" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "screenings_org_idx" ON "screenings" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "watchlist_one_open" ON "watchlist" USING btree ("deal_id") WHERE removed_at is null;