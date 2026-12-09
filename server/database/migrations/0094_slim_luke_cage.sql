CREATE TABLE "github_issue_marker" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"repo_id" bigint NOT NULL,
	"issue_number" integer NOT NULL,
	"issue_node_id" text,
	"github_comment_id" bigint,
	"source_link_id" text,
	"remote_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "github_issue_marker_kind_check" CHECK ("github_issue_marker"."kind" in ('issue_closed','issue_deleted','comment_deleted','issue_transferred'))
);
--> statement-breakpoint
CREATE TABLE "github_sync_op" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"task_id" text,
	"feedback_id" text,
	"task_comment_id" text,
	"connection_id" text,
	"github_comment_id" bigint,
	"actor_user_id" text,
	"not_before" timestamp NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"locked_until" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "github_sync_op_kind_check" CHECK ("github_sync_op"."kind" in ('issue_create','issue_push','issue_close','comment_push','comment_delete','issue_read','comments_read','feedback_issue','repo_read'))
);
--> statement-breakpoint
CREATE TABLE "task_github_comment" (
	"task_comment_id" text PRIMARY KEY NOT NULL,
	"issue_link_id" text NOT NULL,
	"github_comment_id" bigint,
	"state" text DEFAULT 'linked' NOT NULL,
	"snap_body" text DEFAULT '' NOT NULL,
	"remote_updated_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_github_comment_github_comment_id_unique" UNIQUE("github_comment_id"),
	CONSTRAINT "task_github_comment_state_check" CHECK ("task_github_comment"."state" in ('pending','linked','deleted'))
);
--> statement-breakpoint
CREATE TABLE "task_github_issue" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"installation_row_id" text,
	"repo_id" bigint NOT NULL,
	"repo_full_name" text NOT NULL,
	"issue_number" integer,
	"issue_id" bigint,
	"issue_node_id" text,
	"state" text DEFAULT 'linked' NOT NULL,
	"broken_reason" text,
	"snap_title" text DEFAULT '' NOT NULL,
	"snap_body" text DEFAULT '' NOT NULL,
	"snap_open" boolean DEFAULT true NOT NULL,
	"snap_state_reason" text,
	"snap_assignee_ids" bigint[] DEFAULT '{}'::bigint[] NOT NULL,
	"snap_type_label" text,
	"snap_priority_label" text,
	"github_assignees" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"remote_updated_at" timestamp,
	"remote_state" jsonb,
	"synced_at" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_github_issue_task_id_unique" UNIQUE("task_id"),
	CONSTRAINT "task_github_issue_state_check" CHECK ("task_github_issue"."state" in ('pending_create','linked','broken')),
	CONSTRAINT "task_github_issue_broken_check" CHECK (("task_github_issue"."state" = 'broken') = ("task_github_issue"."broken_reason" is not null) and ("task_github_issue"."broken_reason" is null or "task_github_issue"."broken_reason" in ('deleted','transferred','not_found'))),
	CONSTRAINT "task_github_issue_issue_check" CHECK ("task_github_issue"."state" = 'pending_create' or ("task_github_issue"."issue_number" is not null and "task_github_issue"."issue_node_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "conflict" jsonb;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "auto_import" boolean;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "repo_visibility" text;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "content_shared_at" timestamp;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "content_shared_by_user_id" text;--> statement-breakpoint
ALTER TABLE "github_issue_marker" ADD CONSTRAINT "github_issue_marker_source_link_id_task_github_issue_id_fk" FOREIGN KEY ("source_link_id") REFERENCES "public"."task_github_issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD CONSTRAINT "github_sync_op_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD CONSTRAINT "github_sync_op_feedback_id_feedback_id_fk" FOREIGN KEY ("feedback_id") REFERENCES "public"."feedback"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD CONSTRAINT "github_sync_op_connection_id_github_repo_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."github_repo_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD CONSTRAINT "github_sync_op_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_github_comment" ADD CONSTRAINT "task_github_comment_task_comment_id_task_comment_id_fk" FOREIGN KEY ("task_comment_id") REFERENCES "public"."task_comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_github_comment" ADD CONSTRAINT "task_github_comment_issue_link_id_task_github_issue_id_fk" FOREIGN KEY ("issue_link_id") REFERENCES "public"."task_github_issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD CONSTRAINT "task_github_issue_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD CONSTRAINT "task_github_issue_installation_row_id_github_installation_id_fk" FOREIGN KEY ("installation_row_id") REFERENCES "public"."github_installation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD CONSTRAINT "task_github_issue_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_issue_marker_issue_idx" ON "github_issue_marker" USING btree ("repo_id","issue_number");--> statement-breakpoint
CREATE INDEX "github_issue_marker_node_idx" ON "github_issue_marker" USING btree ("issue_node_id");--> statement-breakpoint
CREATE INDEX "github_issue_marker_comment_idx" ON "github_issue_marker" USING btree ("github_comment_id");--> statement-breakpoint
CREATE INDEX "github_issue_marker_created_idx" ON "github_issue_marker" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "github_issue_marker_source_link_idx" ON "github_issue_marker" USING btree ("source_link_id");--> statement-breakpoint
CREATE UNIQUE INDEX "github_sync_op_pending_idx" ON "github_sync_op" USING btree ("kind",coalesce("task_id", ''),coalesce("feedback_id", ''),coalesce("task_comment_id", ''),coalesce("connection_id", ''));--> statement-breakpoint
CREATE INDEX "github_sync_op_due_idx" ON "github_sync_op" USING btree ("not_before");--> statement-breakpoint
CREATE INDEX "task_github_comment_issue_idx" ON "task_github_comment" USING btree ("issue_link_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_github_issue_repo_issue_idx" ON "task_github_issue" USING btree ("repo_id","issue_number");--> statement-breakpoint
CREATE UNIQUE INDEX "task_github_issue_node_idx" ON "task_github_issue" USING btree ("issue_node_id");--> statement-breakpoint
CREATE INDEX "task_github_issue_installation_idx" ON "task_github_issue" USING btree ("installation_row_id");--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD CONSTRAINT "github_repo_connection_content_shared_by_user_id_user_id_fk" FOREIGN KEY ("content_shared_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;