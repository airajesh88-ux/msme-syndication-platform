CREATE TABLE "key_fact_statements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"term_sheet_id" uuid NOT NULL,
	"body" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_by" uuid,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_ip" text
);
--> statement-breakpoint
ALTER TABLE "file_blobs" ALTER COLUMN "bytes" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "file_blobs" ADD COLUMN "backend" text DEFAULT 'postgres' NOT NULL;--> statement-breakpoint
ALTER TABLE "file_blobs" ADD COLUMN "size_bytes" integer;--> statement-breakpoint
ALTER TABLE "key_fact_statements" ADD CONSTRAINT "key_fact_statements_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "key_fact_statements" ADD CONSTRAINT "key_fact_statements_term_sheet_id_term_sheets_id_fk" FOREIGN KEY ("term_sheet_id") REFERENCES "public"."term_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "key_fact_statements_term_sheet" ON "key_fact_statements" USING btree ("term_sheet_id");--> statement-breakpoint
CREATE INDEX "key_fact_statements_deal" ON "key_fact_statements" USING btree ("deal_id");--> statement-breakpoint
ALTER TABLE "file_blobs" ADD CONSTRAINT "file_blobs_backend" CHECK (("file_blobs"."backend" = 'postgres' and "file_blobs"."bytes" is not null) or ("file_blobs"."backend" = 'vercel-blob' and "file_blobs"."bytes" is null));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON key_fact_statements TO app_rw;--> statement-breakpoint
ALTER TABLE key_fact_statements ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY kfs_platform ON key_fact_statements FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY kfs_borrower_read ON key_fact_statements FOR SELECT TO app_rw USING (app_borrower_owns_deal(deal_id));--> statement-breakpoint
CREATE POLICY kfs_borrower_ack ON key_fact_statements FOR UPDATE TO app_rw USING (app_borrower_owns_deal(deal_id)) WITH CHECK (app_borrower_owns_deal(deal_id));
