CREATE TYPE "public"."email_digest" AS ENUM('off', 'hourly', 'daily');--> statement-breakpoint
CREATE TYPE "public"."thread_mute" AS ENUM('mention', 'close', 'date');--> statement-breakpoint
ALTER TYPE "public"."repository_watch_level" ADD VALUE 'custom';--> statement-breakpoint
CREATE TABLE "held_email" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"issue_id" text,
	"release_id" text,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"actor_id" text,
	"reason" text NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "held_email_subject_check" CHECK (num_nonnulls("held_email"."issue_id", "held_email"."release_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "notification_address" (
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"email_id" text NOT NULL,
	CONSTRAINT "notification_address_user_id_organization_id_pk" PRIMARY KEY("user_id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"email_reasons" text[] DEFAULT '{"assigned","mentioned","team_mentioned","review_requested","participating"}' NOT NULL,
	"email_events" text[] DEFAULT '{"opened","commented","reviewed","assigned","closed","released"}' NOT NULL,
	"digest" "email_digest" DEFAULT 'off' NOT NULL,
	"digest_hour" integer DEFAULT 8 NOT NULL,
	"quiet_start" integer,
	"quiet_end" integer,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"auto_watch_created" boolean DEFAULT false NOT NULL,
	"auto_watch_joined" boolean DEFAULT false NOT NULL,
	CONSTRAINT "notification_settings_quiet_check" CHECK (("notification_settings"."quiet_start" is null) = ("notification_settings"."quiet_end" is null))
);
--> statement-breakpoint
CREATE TABLE "repository_watch_label" (
	"user_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"label_id" text NOT NULL,
	CONSTRAINT "repository_watch_label_user_id_repository_id_label_id_pk" PRIMARY KEY("user_id","repository_id","label_id")
);
--> statement-breakpoint
ALTER TABLE "notification" ALTER COLUMN "issue_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_subscription" ADD COLUMN "participating" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_subscription" ADD COLUMN "email" boolean;--> statement-breakpoint
ALTER TABLE "issue_subscription" ADD COLUMN "mute" "thread_mute";--> statement-breakpoint
ALTER TABLE "issue_subscription" ADD COLUMN "muted_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "release_id" text;--> statement-breakpoint
ALTER TABLE "repository_watch" ADD COLUMN "email" boolean;--> statement-breakpoint
ALTER TABLE "repository_watch" ADD COLUMN "email_events" text[];--> statement-breakpoint
ALTER TABLE "repository_watch" ADD COLUMN "activities" text[];--> statement-breakpoint
ALTER TABLE "held_email" ADD CONSTRAINT "held_email_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_email" ADD CONSTRAINT "held_email_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_email" ADD CONSTRAINT "held_email_release_id_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."release"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_email" ADD CONSTRAINT "held_email_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_address" ADD CONSTRAINT "notification_address_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_address" ADD CONSTRAINT "notification_address_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_address" ADD CONSTRAINT "notification_address_email_id_user_email_id_fk" FOREIGN KEY ("email_id") REFERENCES "public"."user_email"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_watch_label" ADD CONSTRAINT "repository_watch_label_label_id_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_watch_label" ADD CONSTRAINT "repository_watch_label_watch_fk" FOREIGN KEY ("user_id","repository_id") REFERENCES "public"."repository_watch"("user_id","repository_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "held_email_user_event_idx" ON "held_email" USING btree ("user_id","event_id");--> statement-breakpoint
CREATE INDEX "held_email_send_idx" ON "held_email" USING btree ("send_at");--> statement-breakpoint
CREATE INDEX "held_email_issue_idx" ON "held_email" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "held_email_release_idx" ON "held_email" USING btree ("release_id");--> statement-breakpoint
CREATE INDEX "repository_watch_label_label_idx" ON "repository_watch_label" USING btree ("label_id");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_release_id_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."release"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_user_release_idx" ON "notification" USING btree ("user_id","release_id");--> statement-breakpoint
CREATE INDEX "notification_release_idx" ON "notification" USING btree ("release_id");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_subject_check" CHECK (num_nonnulls("notification"."issue_id", "notification"."release_id") = 1);--> statement-breakpoint
-- Nothing recorded who was only mentioned; they are covered by the update below, which keeps the email they get today.
UPDATE "issue_subscription" s SET "participating" = true WHERE EXISTS (SELECT 1 FROM "issue" i WHERE i."id" = s."issue_id" AND i."author_id" = s."user_id")
  OR EXISTS (SELECT 1 FROM "issue_comment" c WHERE c."issue_id" = s."issue_id" AND c."author_id" = s."user_id")
  OR EXISTS (SELECT 1 FROM "issue_assignee" a WHERE a."issue_id" = s."issue_id" AND a."user_id" = s."user_id")
  OR EXISTS (SELECT 1 FROM "pull_request" p JOIN "pull_request_review" r ON r."pull_request_id" = p."id" WHERE p."issue_id" = s."issue_id" AND r."author_id" = s."user_id" AND r."submitted_at" IS NOT NULL);--> statement-breakpoint
UPDATE "issue_subscription" SET "email" = true WHERE "subscribed" AND NOT "participating";--> statement-breakpoint
UPDATE "repository_watch" SET "email" = true WHERE "level" = 'all';
