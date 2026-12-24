CREATE TABLE "committee_meetings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"memo_version_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"quorum" integer NOT NULL,
	"approvals_needed" integer NOT NULL,
	"opened_by" uuid NOT NULL,
	"outcome" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "committee_votes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"meeting_id" uuid NOT NULL,
	"voter_id" uuid NOT NULL,
	"vote" text NOT NULL,
	"note" text,
	"voted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "committee_vote_kind" CHECK ("committee_votes"."vote" in ('approve','decline','abstain'))
);
--> statement-breakpoint
CREATE TABLE "memo_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"memo_version_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"via" text NOT NULL,
	"decider_id" uuid NOT NULL,
	"note" text,
	"acknowledged_deviations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revisit_on" text,
	"pdf_attachment_id" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memo_decisions_kind" CHECK ("memo_decisions"."decision" in ('approve','send_back','decline'))
);
--> statement-breakpoint
CREATE TABLE "memo_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"sections" jsonb NOT NULL,
	"figures" jsonb NOT NULL,
	"deviations" jsonb NOT NULL,
	"figures_sha256" text NOT NULL,
	"verified" boolean NOT NULL,
	"verification" jsonb NOT NULL,
	"prepared_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "revisit_on" text;--> statement-breakpoint
ALTER TABLE "committee_meetings" ADD CONSTRAINT "committee_meetings_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_meetings" ADD CONSTRAINT "committee_meetings_memo_version_id_memo_versions_id_fk" FOREIGN KEY ("memo_version_id") REFERENCES "public"."memo_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_votes" ADD CONSTRAINT "committee_votes_meeting_id_committee_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."committee_meetings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memo_decisions" ADD CONSTRAINT "memo_decisions_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memo_decisions" ADD CONSTRAINT "memo_decisions_memo_version_id_memo_versions_id_fk" FOREIGN KEY ("memo_version_id") REFERENCES "public"."memo_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memo_versions" ADD CONSTRAINT "memo_versions_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "committee_one_open" ON "committee_meetings" USING btree ("deal_id") WHERE status = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "committee_votes_once" ON "committee_votes" USING btree ("meeting_id","voter_id");--> statement-breakpoint
CREATE INDEX "memo_decisions_deal_idx" ON "memo_decisions" USING btree ("deal_id","decided_at");--> statement-breakpoint
CREATE UNIQUE INDEX "memo_versions_deal_no" ON "memo_versions" USING btree ("deal_id","version_no");