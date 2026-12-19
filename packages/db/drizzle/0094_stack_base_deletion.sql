ALTER TYPE "public"."issue_event_type" ADD VALUE 'base_ref_deleted';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'automatic_base_change_succeeded';--> statement-breakpoint
-- Stacks now take issue numbers, so the counter starts past every stack already numbered on the old one, or a new stack could take an existing stack's number.
UPDATE "repository" SET "last_issue_number" = greatest("last_issue_number", (SELECT coalesce(max("number"), 0) FROM "pull_request_stack" WHERE "pull_request_stack"."repository_id" = "repository"."id"));--> statement-breakpoint
ALTER TABLE "repository" DROP COLUMN "last_stack_number";