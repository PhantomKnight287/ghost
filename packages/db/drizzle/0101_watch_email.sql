ALTER TABLE "user" ADD COLUMN "email_watching" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_subscription" ADD COLUMN "participating" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_subscription" ADD COLUMN "email" boolean;--> statement-breakpoint
ALTER TABLE "repository_watch" ADD COLUMN "email" boolean;--> statement-breakpoint
-- Nothing recorded who was only mentioned; they are covered by the update below, which keeps the email they get today.
UPDATE "issue_subscription" s SET "participating" = true WHERE EXISTS (SELECT 1 FROM "issue" i WHERE i."id" = s."issue_id" AND i."author_id" = s."user_id")
  OR EXISTS (SELECT 1 FROM "issue_comment" c WHERE c."issue_id" = s."issue_id" AND c."author_id" = s."user_id")
  OR EXISTS (SELECT 1 FROM "issue_assignee" a WHERE a."issue_id" = s."issue_id" AND a."user_id" = s."user_id")
  OR EXISTS (SELECT 1 FROM "pull_request" p JOIN "pull_request_review" r ON r."pull_request_id" = p."id" WHERE p."issue_id" = s."issue_id" AND r."author_id" = s."user_id" AND r."submitted_at" IS NOT NULL);--> statement-breakpoint
UPDATE "issue_subscription" SET "email" = true WHERE "subscribed" AND NOT "participating";--> statement-breakpoint
UPDATE "repository_watch" SET "email" = true WHERE "level" = 'all';
