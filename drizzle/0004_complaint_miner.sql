CREATE TABLE "complaint_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requested_by" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"filter" jsonb NOT NULL,
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "complaint_runs_status" CHECK ("complaint_runs"."status" in ('queued', 'running', 'ok', 'error'))
);
--> statement-breakpoint
ALTER TABLE "complaints" ADD COLUMN "platforms" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "complaints" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "rating" real;--> statement-breakpoint
ALTER TABLE "complaint_runs" ADD CONSTRAINT "complaint_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "complaint_runs" ADD CONSTRAINT "complaint_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "complaint_runs_workspace_created_idx" ON "complaint_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_run_id_complaint_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."complaint_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "complaints_workspace_subject_label_unique" ON "complaints" USING btree ("workspace_id","subject",lower("cluster_label"));--> statement-breakpoint
CREATE INDEX "signals_workspace_subject_idx" ON "signals" USING btree ("workspace_id","subject");--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_rating_range" CHECK ("signals"."rating" is null or ("signals"."rating" >= 0 and "signals"."rating" <= 5));