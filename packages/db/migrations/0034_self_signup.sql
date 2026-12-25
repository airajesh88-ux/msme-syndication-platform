CREATE TABLE "signup_applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"profile_type" text NOT NULL,
	"email" text NOT NULL,
	"contact_name" text NOT NULL,
	"org_name" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp with time zone,
	"reviewer_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	"change_request_id" uuid,
	"org_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "signup_applications_type_chk" CHECK ("signup_applications"."profile_type" in ('borrower','lender','partner')),
	CONSTRAINT "signup_applications_status_chk" CHECK ("signup_applications"."status" in ('draft','submitted','approval_pending','approved','rejected','withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "signup_throttle" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signup_applications" ADD CONSTRAINT "signup_applications_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup_applications" ADD CONSTRAINT "signup_applications_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "signup_applications_user_idx" ON "signup_applications" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "signup_applications_status_idx" ON "signup_applications" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "signup_applications_one_open" ON "signup_applications" USING btree ("user_id") WHERE "signup_applications"."status" in ('draft','submitted','approval_pending');--> statement-breakpoint
CREATE INDEX "signup_throttle_key_idx" ON "signup_throttle" USING btree ("key_hash","created_at");--> statement-breakpoint
-- Self sign-up. Staff see every application; an applicant sees and edits only their own,
-- and only while it is a draft. Decisions are the platform's alone.
GRANT SELECT, INSERT, UPDATE ON signup_applications TO app_rw;--> statement-breakpoint
ALTER TABLE signup_applications ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY signup_applications_platform ON signup_applications FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY signup_applications_own_read ON signup_applications FOR SELECT TO app_rw USING (user_id = app_user_id());--> statement-breakpoint
CREATE POLICY signup_applications_own_insert ON signup_applications FOR INSERT TO app_rw WITH CHECK (user_id = app_user_id() AND status = 'draft');--> statement-breakpoint
CREATE POLICY signup_applications_own_update ON signup_applications FOR UPDATE TO app_rw USING (user_id = app_user_id() AND status = 'draft') WITH CHECK (user_id = app_user_id() AND status IN ('draft','submitted','withdrawn'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION signup_applications_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_rw' AND NOT app_is_platform() THEN
    IF NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason OR NEW.change_request_id IS DISTINCT FROM OLD.change_request_id
       OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.profile_type IS DISTINCT FROM OLD.profile_type THEN
      RAISE EXCEPTION 'only the platform can decide a sign-up' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER signup_applications_guard BEFORE UPDATE ON signup_applications FOR EACH ROW EXECUTE FUNCTION signup_applications_guard();--> statement-breakpoint
-- Throttle counters are written by the system context only.
GRANT SELECT, INSERT, DELETE ON signup_throttle TO app_rw;--> statement-breakpoint
ALTER TABLE signup_throttle ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY signup_throttle_platform ON signup_throttle FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());
