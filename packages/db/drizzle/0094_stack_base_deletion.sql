ALTER TYPE "public"."issue_event_type" ADD VALUE 'base_ref_deleted';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'automatic_base_change_succeeded';--> statement-breakpoint
ALTER TABLE "repository" DROP COLUMN "last_stack_number";