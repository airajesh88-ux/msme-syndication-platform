CREATE TABLE "control_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"control_code" text NOT NULL,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text NOT NULL,
	"kind" text NOT NULL,
	"notes" text,
	"evidence_ref" text,
	"run_by" uuid,
	"job_run_id" uuid,
	"exception_id" uuid,
	CONSTRAINT "control_runs_result_chk" CHECK ("control_runs"."result" in ('pass','fail'))
);
--> statement-breakpoint
CREATE TABLE "controls" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"objective" text NOT NULL,
	"owner_role" text NOT NULL,
	"frequency" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"linked_job" text,
	"milestone" text,
	"last_run_at" timestamp with time zone,
	"last_result" text
);
--> statement-breakpoint
CREATE TABLE "deals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"borrower_org_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"loan_type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "deals_code_unique" UNIQUE("code"),
	CONSTRAINT "deals_amount_positive" CHECK ("deals"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "kri_values" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kri_key" text NOT NULL,
	"value" integer NOT NULL,
	"rag" text NOT NULL,
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "sla_timers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"breach_count" integer DEFAULT 0 NOT NULL,
	"first_breached_at" timestamp with time zone,
	"escalated_to_role" text,
	"escalated_at" timestamp with time zone,
	"exception_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sla_timers_task_id_unique" UNIQUE("task_id")
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"deal_id" uuid,
	"deal_ref" text,
	"workflow_state" text,
	"template_key" text,
	"title" text NOT NULL,
	"description" text,
	"assignee_role" text NOT NULL,
	"assignee_user_id" uuid,
	"required" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"completion_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "tasks_status_chk" CHECK ("tasks"."status" in ('open','done','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "workflow_instances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"definition" text DEFAULT 'deal' NOT NULL,
	"entity_type" text DEFAULT 'deal' NOT NULL,
	"entity_id" uuid NOT NULL,
	"org_id" uuid,
	"state" text NOT NULL,
	"state_entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "workflow_transitions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"instance_id" uuid NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"actor_user_id" uuid,
	"reason" text,
	"override_reason" text,
	"guard_failures" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "control_code" text;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "owner_role" text;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "assigned_to" uuid;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "escalation_level" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "last_escalated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "clear_note" text;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "control_runs" ADD CONSTRAINT "control_runs_control_code_controls_code_fk" FOREIGN KEY ("control_code") REFERENCES "public"."controls"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_borrower_org_id_organizations_id_fk" FOREIGN KEY ("borrower_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_timers" ADD CONSTRAINT "sla_timers_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_timers" ADD CONSTRAINT "sla_timers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_transitions" ADD CONSTRAINT "workflow_transitions_instance_id_workflow_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."workflow_instances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "control_runs_control_idx" ON "control_runs" USING btree ("control_code","ran_at");--> statement-breakpoint
CREATE INDEX "deals_borrower_idx" ON "deals" USING btree ("borrower_org_id");--> statement-breakpoint
CREATE INDEX "kri_values_key_idx" ON "kri_values" USING btree ("kri_key","measured_at");--> statement-breakpoint
CREATE INDEX "sla_timers_due_idx" ON "sla_timers" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "tasks_org_status_idx" ON "tasks" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "tasks_deal_idx" ON "tasks" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "tasks_assignee_idx" ON "tasks" USING btree ("assignee_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_instances_entity" ON "workflow_instances" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "workflow_instances_state_idx" ON "workflow_instances" USING btree ("state");--> statement-breakpoint
CREATE INDEX "workflow_transitions_instance_idx" ON "workflow_transitions" USING btree ("instance_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "exceptions_open_dedupe" ON "exceptions" USING btree ("dedupe_key") WHERE "exceptions"."status" = 'open' and "exceptions"."dedupe_key" is not null;