CREATE TABLE "data_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"org_id" uuid NOT NULL,
	"raised_by" uuid NOT NULL,
	"kind" text NOT NULL,
	"details" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"response" text,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_requests_ref_unique" UNIQUE("ref"),
	CONSTRAINT "data_requests_kind_chk" CHECK ("data_requests"."kind" in ('access','correction','erasure','nomination')),
	CONSTRAINT "data_requests_status_chk" CHECK ("data_requests"."status" in ('open','in_progress','completed','refused'))
);
--> statement-breakpoint
CREATE TABLE "legal_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"placed_by" uuid NOT NULL,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_by" uuid,
	"released_at" timestamp with time zone,
	"release_note" text,
	CONSTRAINT "legal_holds_type_chk" CHECK ("legal_holds"."entity_type" in ('deal','borrower','lead'))
);
--> statement-breakpoint
ALTER TABLE "auth_user" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "auth_user" ADD COLUMN "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "data_requests" ADD CONSTRAINT "data_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_requests_org_idx" ON "data_requests" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "legal_holds_entity_idx" ON "legal_holds" USING btree ("entity_type","entity_id");--> statement-breakpoint
-- Legal holds are the platform's own records.
GRANT SELECT, INSERT, UPDATE ON legal_holds TO app_rw;--> statement-breakpoint
ALTER TABLE legal_holds ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY legal_holds_platform ON legal_holds FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
-- Data-rights requests: the person's organisation reads its own and raises new ones; the platform handles them.
GRANT SELECT, INSERT, UPDATE ON data_requests TO app_rw;--> statement-breakpoint
ALTER TABLE data_requests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY data_requests_platform ON data_requests FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY data_requests_own_read ON data_requests FOR SELECT TO app_rw USING (org_id = app_org_id());--> statement-breakpoint
CREATE POLICY data_requests_own_insert ON data_requests FOR INSERT TO app_rw WITH CHECK (org_id = app_org_id() AND raised_by = app_user_id() AND status = 'open');
