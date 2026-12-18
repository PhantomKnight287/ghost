CREATE TYPE "public"."merge_request_status" AS ENUM('pending', 'merged', 'failed');--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'added_to_stack';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'removed_from_stack';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'base_ref_changed';--> statement-breakpoint
CREATE TABLE "pull_request_merge_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pull_request_id" text NOT NULL,
	"stack_id" text,
	"requester_id" text NOT NULL,
	"status" "merge_request_status" DEFAULT 'pending' NOT NULL,
	"merge_method" text NOT NULL,
	"merge_action" text NOT NULL,
	"expected_head_sha" text NOT NULL,
	"bypass_rules" boolean DEFAULT false NOT NULL,
	"sha" text,
	"message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pull_request_stack" (
	"id" text PRIMARY KEY NOT NULL,
	"numeric_id" bigint GENERATED ALWAYS AS IDENTITY (sequence name "pull_request_stack_numeric_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" text NOT NULL,
	"number" integer NOT NULL,
	"base_ref" text NOT NULL,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_stack_numericId_unique" UNIQUE("numeric_id")
);
--> statement-breakpoint
CREATE TABLE "pull_request_stack_entry" (
	"stack_id" text NOT NULL,
	"pull_request_id" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "pull_request_stack_entry_pullRequestId_unique" UNIQUE("pull_request_id")
);
--> statement-breakpoint
ALTER TABLE "repository" ADD COLUMN "last_stack_number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pull_request_merge_request" ADD CONSTRAINT "pull_request_merge_request_pull_request_id_pull_request_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_merge_request" ADD CONSTRAINT "pull_request_merge_request_stack_id_pull_request_stack_id_fk" FOREIGN KEY ("stack_id") REFERENCES "public"."pull_request_stack"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_merge_request" ADD CONSTRAINT "pull_request_merge_request_requester_id_user_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_stack" ADD CONSTRAINT "pull_request_stack_repository_id_repository_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repository"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_stack" ADD CONSTRAINT "pull_request_stack_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_stack_entry" ADD CONSTRAINT "pull_request_stack_entry_stack_id_pull_request_stack_id_fk" FOREIGN KEY ("stack_id") REFERENCES "public"."pull_request_stack"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_stack_entry" ADD CONSTRAINT "pull_request_stack_entry_pull_request_id_pull_request_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pull_request_merge_request_pending_idx" ON "pull_request_merge_request" USING btree ("pull_request_id") WHERE "pull_request_merge_request"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "pull_request_stack_repository_number_idx" ON "pull_request_stack" USING btree ("repository_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "pull_request_stack_entry_position_idx" ON "pull_request_stack_entry" USING btree ("stack_id","position");