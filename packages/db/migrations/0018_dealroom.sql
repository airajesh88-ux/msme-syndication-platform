CREATE TABLE "commitments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"lender_id" uuid NOT NULL,
	"lender_org_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"rate_bps" integer NOT NULL,
	"tenor_months" integer NOT NULL,
	"conditions" text,
	"status" text NOT NULL,
	"allocated_paise" bigint,
	"allocated_by" uuid,
	"allocated_at" timestamp with time zone,
	"submitted_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commitments_status" CHECK ("commitments"."status" in ('indicative','firm','withdrawn')),
	CONSTRAINT "commitments_positive" CHECK ("commitments"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "deal_lenders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"lender_id" uuid NOT NULL,
	"lender_org_id" uuid NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'shortlisted' NOT NULL,
	"rank" integer,
	"score" integer,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"soft_gaps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"teaser" jsonb,
	"teaser_sent_at" timestamp with time zone,
	"grant_days" integer DEFAULT 30 NOT NULL,
	"nda_body" text,
	"nda_sha256" text,
	"nda_signed_by" uuid,
	"nda_signed_name" text,
	"nda_signed_at" timestamp with time zone,
	"nda_signed_ip" text,
	"borrower_decision_by" uuid,
	"borrower_decision_at" timestamp with time zone,
	"borrower_note" text,
	"declined_reason" text,
	"declined_at" timestamp with time zone,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deal_lenders_status" CHECK ("deal_lenders"."status" in ('shortlisted','borrower_approved','borrower_excluded','teaser_sent','nda_signed','declined','dropped'))
);
--> statement-breakpoint
CREATE TABLE "deal_questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"lender_org_id" uuid NOT NULL,
	"asked_by" uuid NOT NULL,
	"question" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"task_id" uuid,
	"answer" text,
	"answered_by" uuid,
	"answered_at" timestamp with time zone,
	"released_by" uuid,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deal_questions_status" CHECK ("deal_questions"."status" in ('open','answered','released'))
);
--> statement-breakpoint
CREATE TABLE "deal_room_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"storage_key" text,
	"filename" text,
	"content_type" text,
	"sha256" text,
	"memo_version_id" uuid,
	"shared_by" uuid NOT NULL,
	"shared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "deal_views" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"lender_org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"item_id" uuid,
	"action" text NOT NULL,
	"ip" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "match_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"results" jsonb NOT NULL,
	"ran_by" uuid NOT NULL,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "term_sheets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"body" text NOT NULL,
	"sha256" text NOT NULL,
	"allocations" jsonb NOT NULL,
	"status" text DEFAULT 'issued' NOT NULL,
	"issued_by" uuid NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_by" uuid,
	"accepted_name" text,
	"accepted_at" timestamp with time zone,
	"accepted_ip" text,
	CONSTRAINT "term_sheets_status" CHECK ("term_sheets"."status" in ('issued','accepted','superseded'))
);
--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_lender_id_lenders_id_fk" FOREIGN KEY ("lender_id") REFERENCES "public"."lenders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_lender_org_id_organizations_id_fk" FOREIGN KEY ("lender_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_lenders" ADD CONSTRAINT "deal_lenders_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_lenders" ADD CONSTRAINT "deal_lenders_lender_id_lenders_id_fk" FOREIGN KEY ("lender_id") REFERENCES "public"."lenders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_lenders" ADD CONSTRAINT "deal_lenders_lender_org_id_organizations_id_fk" FOREIGN KEY ("lender_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_questions" ADD CONSTRAINT "deal_questions_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_questions" ADD CONSTRAINT "deal_questions_lender_org_id_organizations_id_fk" FOREIGN KEY ("lender_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_room_items" ADD CONSTRAINT "deal_room_items_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_views" ADD CONSTRAINT "deal_views_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_views" ADD CONSTRAINT "deal_views_lender_org_id_organizations_id_fk" FOREIGN KEY ("lender_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_runs" ADD CONSTRAINT "match_runs_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_sheets" ADD CONSTRAINT "term_sheets_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commitments_once" ON "commitments" USING btree ("deal_id","lender_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deal_lenders_once" ON "deal_lenders" USING btree ("deal_id","lender_id");--> statement-breakpoint
CREATE INDEX "deal_lenders_lender_idx" ON "deal_lenders" USING btree ("lender_org_id");--> statement-breakpoint
CREATE INDEX "deal_questions_deal_idx" ON "deal_questions" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "deal_room_items_deal_idx" ON "deal_room_items" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "deal_views_deal_idx" ON "deal_views" USING btree ("deal_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "term_sheets_version" ON "term_sheets" USING btree ("deal_id","version_no");