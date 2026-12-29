CREATE TABLE "data_key" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text,
	"organization_id" text,
	"wrapped_key" text NOT NULL,
	"master_key_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_key_repositoryId_unique" UNIQUE("repository_id"),
	CONSTRAINT "data_key_organizationId_unique" UNIQUE("organization_id"),
	CONSTRAINT "data_key_owner" CHECK (num_nonnulls(repository_id, organization_id) = 1)
);
--> statement-breakpoint
ALTER TABLE "data_key" ADD CONSTRAINT "data_key_repository_id_repository_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repository"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_key" ADD CONSTRAINT "data_key_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;