CREATE TABLE "borrower_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "borrower_groups_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "terms_approval_hash" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "terms_approved_by" uuid;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "terms_approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral_partners" ADD COLUMN "kyc_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "referral_partners" ADD COLUMN "kyc_checked_by" uuid;--> statement-breakpoint
ALTER TABLE "referral_partners" ADD COLUMN "kyc_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral_partners" ADD COLUMN "kyc_note" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_group_id_borrower_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."borrower_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Promoter groups are the arranger's own analysis: platform staff only.
GRANT SELECT, INSERT, UPDATE ON borrower_groups TO app_rw;--> statement-breakpoint
ALTER TABLE borrower_groups ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY borrower_groups_platform ON borrower_groups FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
-- A partner's own check status can only be set by the platform.
CREATE OR REPLACE FUNCTION referral_partners_kyc_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.kyc_status IS DISTINCT FROM OLD.kyc_status OR NEW.kyc_checked_by IS DISTINCT FROM OLD.kyc_checked_by) AND current_user = 'app_rw' AND NOT app_is_platform() THEN
    RAISE EXCEPTION 'only the platform can record a partner check' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER referral_partners_kyc_guard BEFORE UPDATE ON referral_partners FOR EACH ROW EXECUTE FUNCTION referral_partners_kyc_guard();
