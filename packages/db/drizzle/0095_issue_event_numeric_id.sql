ALTER TABLE "issue_event" ADD COLUMN "numeric_id" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "issue_event_numeric_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "issue_event" ADD CONSTRAINT "issue_event_numericId_unique" UNIQUE("numeric_id");--> statement-breakpoint
-- Stack events name the stack by its text id; GitHub's timeline names it by its numeric one, which a dissolved stack no longer has.
UPDATE "issue_event" e SET "details" = e."details" || jsonb_build_object('stackNumericId', s."numeric_id") FROM "pull_request_stack" s WHERE e."type" IN ('added_to_stack', 'removed_from_stack') AND e."details"->>'stackId' = s."id";
