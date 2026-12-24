CREATE TABLE "deal_room_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"lender_org_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"granted_by" uuid,
	"amount_cap_paise" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lender_agreements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lender_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"doc_version" integer NOT NULL,
	"fee_bps" integer NOT NULL,
	"non_circumvention_months" integer NOT NULL,
	"body" text NOT NULL,
	"sha256" text NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"signed_at" timestamp with time zone,
	"signed_by" uuid,
	"signatory_id" uuid,
	"signed_name" text,
	"signed_ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lender_profile_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lender_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"profile" jsonb NOT NULL,
	"change_note" text NOT NULL,
	"change_request_id" uuid,
	"proposed_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"effective_from" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "lender_profile_status_chk" CHECK ("lender_profile_versions"."status" in ('pending','active','superseded','rejected','withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "lender_signatories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lender_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"designation" text NOT NULL,
	"email" text NOT NULL,
	"pan_enc" text,
	"pan_hash" text,
	"pan_last4" text,
	"authority_ref" text,
	"kyc_status" text DEFAULT 'not_started' NOT NULL,
	"kyc_checked_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lenders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"lender_type" text NOT NULL,
	"status" text DEFAULT 'pending_kyc' NOT NULL,
	"legal_name" text,
	"regulator_ref" text,
	"pan_enc" text,
	"pan_hash" text,
	"pan_last4" text,
	"registered_address" text,
	"kyb_status" text DEFAULT 'not_started' NOT NULL,
	"kyb_checked_at" timestamp with time zone,
	"fee_bps" integer NOT NULL,
	"activated_at" timestamp with time zone,
	"suspended_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "lenders_org_id_unique" UNIQUE("org_id"),
	CONSTRAINT "lenders_code_unique" UNIQUE("code"),
	CONSTRAINT "lenders_status_chk" CHECK ("lenders"."status" in ('pending_kyc','pending_agreement','active','suspended')),
	CONSTRAINT "lenders_type_chk" CHECK ("lenders"."lender_type" in ('bank','nbfc','aif','family_office','other'))
);
--> statement-breakpoint
ALTER TABLE "deal_room_grants" ADD CONSTRAINT "deal_room_grants_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_room_grants" ADD CONSTRAINT "deal_room_grants_lender_org_id_organizations_id_fk" FOREIGN KEY ("lender_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_agreements" ADD CONSTRAINT "lender_agreements_lender_id_lenders_id_fk" FOREIGN KEY ("lender_id") REFERENCES "public"."lenders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_agreements" ADD CONSTRAINT "lender_agreements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_agreements" ADD CONSTRAINT "lender_agreements_signatory_id_lender_signatories_id_fk" FOREIGN KEY ("signatory_id") REFERENCES "public"."lender_signatories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_profile_versions" ADD CONSTRAINT "lender_profile_versions_lender_id_lenders_id_fk" FOREIGN KEY ("lender_id") REFERENCES "public"."lenders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_profile_versions" ADD CONSTRAINT "lender_profile_versions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_signatories" ADD CONSTRAINT "lender_signatories_lender_id_lenders_id_fk" FOREIGN KEY ("lender_id") REFERENCES "public"."lenders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lender_signatories" ADD CONSTRAINT "lender_signatories_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lenders" ADD CONSTRAINT "lenders_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deal_room_grants_lender_idx" ON "deal_room_grants" USING btree ("lender_org_id");--> statement-breakpoint
CREATE INDEX "deal_room_grants_deal_idx" ON "deal_room_grants" USING btree ("deal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lender_agreements_version" ON "lender_agreements" USING btree ("lender_id","doc_version");--> statement-breakpoint
CREATE UNIQUE INDEX "lender_profile_versions_no" ON "lender_profile_versions" USING btree ("lender_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "lender_profile_one_active" ON "lender_profile_versions" USING btree ("lender_id") WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "lender_profile_one_pending" ON "lender_profile_versions" USING btree ("lender_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "lender_signatories_lender_idx" ON "lender_signatories" USING btree ("lender_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lender_signatories_email" ON "lender_signatories" USING btree ("lender_id","email") WHERE status = 'active';