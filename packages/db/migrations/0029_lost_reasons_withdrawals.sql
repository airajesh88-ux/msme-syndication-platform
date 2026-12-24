ALTER TABLE "legal_holds" DROP CONSTRAINT "legal_holds_type_chk";--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "rejected_category" text;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "withdrawn_reason" text;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_type_chk" CHECK ("legal_holds"."entity_type" in ('deal','borrower','lead'));