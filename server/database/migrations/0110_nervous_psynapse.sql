CREATE TABLE "feedback_github_issue" (
	"id" text PRIMARY KEY NOT NULL,
	"feedback_id" text NOT NULL,
	"connection_id" text,
	"installation_row_id" text,
	"repo_id" bigint NOT NULL,
	"repo_full_name" text NOT NULL,
	"issue_number" integer,
	"issue_id" bigint,
	"issue_node_id" text,
	"state" text DEFAULT 'pending_create' NOT NULL,
	"issue_open" boolean DEFAULT true NOT NULL,
	"issue_state_reason" text,
	"remote_updated_at" timestamp,
	"create_attempt_at" timestamp,
	"create_attempt_by" text,
	"create_attempt_id" text,
	"create_attempt_title" text,
	"sync_error" text,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "feedback_github_issue_feedback_id_unique" UNIQUE("feedback_id"),
	CONSTRAINT "feedback_github_issue_state_check" CHECK ("feedback_github_issue"."state" in ('pending_create','linked','broken')),
	CONSTRAINT "feedback_github_issue_issue_check" CHECK ("feedback_github_issue"."state" = 'pending_create' or ("feedback_github_issue"."issue_number" is not null and "feedback_github_issue"."issue_node_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "feedback_github_settings" (
	"project_id" text PRIMARY KEY NOT NULL,
	"mode" text DEFAULT 'off' NOT NULL,
	"connection_id" text,
	"auto_create" boolean DEFAULT false NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "feedback_github_settings_mode_check" CHECK ("feedback_github_settings"."mode" in ('off','task_and_issue','issue_only'))
);
--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "create_as_app" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_github_issue" ADD CONSTRAINT "feedback_github_issue_feedback_id_feedback_id_fk" FOREIGN KEY ("feedback_id") REFERENCES "public"."feedback"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_github_issue" ADD CONSTRAINT "feedback_github_issue_connection_id_github_repo_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."github_repo_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_github_issue" ADD CONSTRAINT "feedback_github_issue_installation_row_id_github_installation_id_fk" FOREIGN KEY ("installation_row_id") REFERENCES "public"."github_installation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_github_issue" ADD CONSTRAINT "feedback_github_issue_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_github_settings" ADD CONSTRAINT "feedback_github_settings_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_github_settings" ADD CONSTRAINT "feedback_github_settings_connection_id_github_repo_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."github_repo_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_github_settings" ADD CONSTRAINT "feedback_github_settings_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_github_issue_repo_issue_idx" ON "feedback_github_issue" USING btree ("repo_id","issue_number");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_github_issue_node_idx" ON "feedback_github_issue" USING btree ("issue_node_id");--> statement-breakpoint
CREATE INDEX "feedback_github_issue_connection_idx" ON "feedback_github_issue" USING btree ("connection_id");