CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "issue_title_trgm_idx" ON "issue" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "issue_body_trgm_idx" ON "issue" USING gin ("body" gin_trgm_ops);