CREATE TABLE "signal_formats" (
	"signal_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"format_id" uuid,
	"hook" text DEFAULT '' NOT NULL,
	"format_type" "format_type" DEFAULT 'other' NOT NULL,
	"structure" text DEFAULT '' NOT NULL,
	"sound" text,
	"pattern" text DEFAULT '' NOT NULL,
	"hook_template" text DEFAULT '' NOT NULL,
	"prompt_version" integer NOT NULL,
	"extracted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "formats" ADD COLUMN "cluster_key" text;--> statement-breakpoint
ALTER TABLE "formats" ADD COLUMN "scored_week" text;--> statement-breakpoint
ALTER TABLE "formats" ADD COLUMN "rising" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "signal_formats" ADD CONSTRAINT "signal_formats_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signal_formats" ADD CONSTRAINT "signal_formats_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signal_formats" ADD CONSTRAINT "signal_formats_format_id_formats_id_fk" FOREIGN KEY ("format_id") REFERENCES "public"."formats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "signal_formats_workspace_format_idx" ON "signal_formats" USING btree ("workspace_id","format_id");--> statement-breakpoint
CREATE UNIQUE INDEX "formats_workspace_cluster_key" ON "formats" USING btree ("workspace_id","cluster_key") WHERE "formats"."cluster_key" is not null;