CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"service" text NOT NULL,
	"data_held" text NOT NULL,
	"data_location" text NOT NULL,
	"criticality" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'in_use' NOT NULL,
	"due_diligence" text DEFAULT 'not_started' NOT NULL,
	"contract_signed" boolean DEFAULT false NOT NULL,
	"dpa_signed" boolean DEFAULT false NOT NULL,
	"last_reviewed_on" text,
	"next_review_on" text,
	"notes" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendors_name_unique" UNIQUE("name"),
	CONSTRAINT "vendors_criticality_chk" CHECK ("vendors"."criticality" in ('high','medium','low')),
	CONSTRAINT "vendors_status_chk" CHECK ("vendors"."status" in ('in_use','planned','retired')),
	CONSTRAINT "vendors_dd_chk" CHECK ("vendors"."due_diligence" in ('not_started','in_progress','done'))
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON vendors TO app_rw;--> statement-breakpoint
ALTER TABLE vendors ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY vendors_platform ON vendors FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());
