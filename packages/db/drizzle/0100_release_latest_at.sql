ALTER TABLE "release" ADD COLUMN "latest_at" timestamp with time zone;--> statement-breakpoint
-- The latest release was the newest published one until now.
UPDATE "release" SET "latest_at" = "published_at";
