CREATE TABLE "pull_request_viewed_file" (
	"id" text PRIMARY KEY NOT NULL,
	"pull_request_id" text NOT NULL,
	"user_id" text NOT NULL,
	"path" text NOT NULL,
	"path_key" text GENERATED ALWAYS AS (md5(path)) STORED NOT NULL,
	"blobs" text NOT NULL,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_viewed_file_id_unique" UNIQUE("id")
);
--> statement-breakpoint
ALTER TABLE "pull_request_viewed_file" ADD CONSTRAINT "pull_request_viewed_file_pull_request_id_pull_request_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_viewed_file" ADD CONSTRAINT "pull_request_viewed_file_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pull_request_viewed_file_pull_request_id_user_id_path_key_index" ON "pull_request_viewed_file" USING btree ("pull_request_id","user_id","path_key");