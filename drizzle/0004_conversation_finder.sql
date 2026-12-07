ALTER TABLE "threads" ADD COLUMN "intent_reason" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "drafted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "threads_workspace_status_intent_idx" ON "threads" USING btree ("workspace_id","status","intent_score");--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_intent_range" CHECK ("threads"."intent_score" >= 0 and "threads"."intent_score" <= 1);