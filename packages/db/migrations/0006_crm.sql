CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lead_id" uuid,
	"deal_id" uuid,
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"company_name" text NOT NULL,
	"contact_name" text NOT NULL,
	"contact_email" text,
	"contact_phone_enc" text,
	"contact_phone_hash" text,
	"city" text,
	"sector" text NOT NULL,
	"turnover_band" text NOT NULL,
	"requested_amount_paise" bigint NOT NULL,
	"purpose" text,
	"source" text NOT NULL,
	"partner_id" uuid,
	"partner_org_id" uuid,
	"owner_user_id" uuid,
	"status" text DEFAULT 'new' NOT NULL,
	"qualification" jsonb,
	"qualified_at" timestamp with time zone,
	"qualified_by" uuid,
	"rejected_reason" text,
	"deal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "leads_code_unique" UNIQUE("code"),
	CONSTRAINT "leads_status_chk" CHECK ("leads"."status" in ('new','contacted','qualified','converted','rejected')),
	CONSTRAINT "leads_amount_positive" CHECK ("leads"."requested_amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "mandate_letters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"borrower_org_id" uuid NOT NULL,
	"doc_version" integer NOT NULL,
	"fee_bps" integer NOT NULL,
	"fee_paise" bigint NOT NULL,
	"body" text NOT NULL,
	"sha256" text NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"signed_at" timestamp with time zone,
	"signed_by" uuid,
	"signed_name" text,
	"signed_ip" text,
	"sign_method" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "referral_agreements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"partner_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"doc_version" integer NOT NULL,
	"fee_bps" integer NOT NULL,
	"body" text NOT NULL,
	"sha256" text NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"accepted_name" text,
	"accepted_ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "referral_partners" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"status" text DEFAULT 'pending_agreement' NOT NULL,
	"fee_bps" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "referral_partners_org_id_unique" UNIQUE("org_id"),
	CONSTRAINT "referral_partners_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "href" text;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_partner_id_referral_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."referral_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_partner_org_id_organizations_id_fk" FOREIGN KEY ("partner_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mandate_letters" ADD CONSTRAINT "mandate_letters_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mandate_letters" ADD CONSTRAINT "mandate_letters_borrower_org_id_organizations_id_fk" FOREIGN KEY ("borrower_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_agreements" ADD CONSTRAINT "referral_agreements_partner_id_referral_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."referral_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_agreements" ADD CONSTRAINT "referral_agreements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_partners" ADD CONSTRAINT "referral_partners_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activities_lead_idx" ON "activities" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "activities_deal_idx" ON "activities" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "leads_partner_idx" ON "leads" USING btree ("partner_org_id");--> statement-breakpoint
CREATE INDEX "leads_owner_idx" ON "leads" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mandate_letters_version" ON "mandate_letters" USING btree ("deal_id","doc_version");--> statement-breakpoint
CREATE INDEX "mandate_letters_borrower_idx" ON "mandate_letters" USING btree ("borrower_org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "referral_agreements_version" ON "referral_agreements" USING btree ("partner_id","doc_version");