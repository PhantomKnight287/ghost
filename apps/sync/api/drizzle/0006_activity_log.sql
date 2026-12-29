DROP INDEX "activity_sync_id_at_index";--> statement-breakpoint
CREATE INDEX "activity_sync_id_id_index" ON "activity" USING btree ("sync_id","id");--> statement-breakpoint
CREATE INDEX "activity_problems_index" ON "activity" USING btree ("sync_id","id") WHERE "activity"."error" is not null;--> statement-breakpoint
CREATE INDEX "activity_summary_index" ON "activity" USING hash ("summary");