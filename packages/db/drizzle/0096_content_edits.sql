CREATE TYPE "public"."content_edit_target" AS ENUM('issue', 'issue_comment', 'review', 'review_comment', 'label', 'release', 'repository');--> statement-breakpoint
CREATE TABLE "content_edit" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"target_type" "content_edit_target" NOT NULL,
	"target_id" text NOT NULL,
	"editor_id" text,
	"changes" jsonb,
	"edited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_id" text
);
--> statement-breakpoint
ALTER TABLE "content_edit" ADD CONSTRAINT "content_edit_repository_id_repository_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repository"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_edit" ADD CONSTRAINT "content_edit_editor_id_user_id_fk" FOREIGN KEY ("editor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_edit" ADD CONSTRAINT "content_edit_deleted_by_id_user_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_edit_target_idx" ON "content_edit" USING btree ("target_type","target_id","edited_at");