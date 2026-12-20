ALTER TABLE "issue_event" ADD COLUMN "numeric_id" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "issue_event_numeric_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "issue_event" ADD CONSTRAINT "issue_event_numericId_unique" UNIQUE("numeric_id");--> statement-breakpoint
-- Types compare as text: one transaction may apply every migration, and Postgres before 17 refuses an enum value added in it until it commits.
-- Stack events name the stack by its text id; GitHub's timeline names it by its numeric one, which a dissolved stack no longer has.
UPDATE "issue_event" e SET "details" = e."details" || jsonb_build_object('stackNumericId', s."numeric_id") FROM "pull_request_stack" s WHERE e."type"::text IN ('added_to_stack', 'removed_from_stack') AND e."details"->>'stackId' = s."id";
--> statement-breakpoint
-- base_ref_deleted now records the branch; one recorded before it was a retarget's from, or else the base the closed request still names.
UPDATE "issue_event" e SET "details" = jsonb_build_object('ref', coalesce((SELECT a."details"->>'from' FROM "issue_event" a WHERE a."issue_id" = e."issue_id" AND a."type"::text IN ('automatic_base_change_succeeded', 'base_ref_changed') AND a."created_at" >= e."created_at" ORDER BY a."created_at" LIMIT 1), (SELECT p."base_ref" FROM "pull_request" p WHERE p."issue_id" = e."issue_id"))) WHERE e."type"::text = 'base_ref_deleted' AND e."details" IS NULL;
