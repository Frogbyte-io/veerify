CREATE TABLE "github_label_mapping" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"repo_id" bigint NOT NULL,
	"github_label_id" bigint NOT NULL,
	"github_label_node_id" text NOT NULL,
	"github_label_name" text NOT NULL,
	"task_label_id" text NOT NULL,
	"verified_at" timestamp,
	"suspended_at" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_sync_op" DROP CONSTRAINT "github_sync_op_kind_check";--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "snap_labels" bigint[] DEFAULT '{}'::bigint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "labels_in_flight" jsonb;--> statement-breakpoint
ALTER TABLE "github_label_mapping" ADD CONSTRAINT "github_label_mapping_connection_id_github_repo_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."github_repo_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_label_mapping" ADD CONSTRAINT "github_label_mapping_task_label_id_task_label_id_fk" FOREIGN KEY ("task_label_id") REFERENCES "public"."task_label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_label_mapping" ADD CONSTRAINT "github_label_mapping_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "github_label_mapping_github_label_idx" ON "github_label_mapping" USING btree ("connection_id","github_label_id");--> statement-breakpoint
CREATE UNIQUE INDEX "github_label_mapping_task_label_idx" ON "github_label_mapping" USING btree ("connection_id","task_label_id");--> statement-breakpoint
CREATE INDEX "github_label_mapping_repo_label_idx" ON "github_label_mapping" USING btree ("repo_id","github_label_id");--> statement-breakpoint
CREATE INDEX "github_label_mapping_label_idx" ON "github_label_mapping" USING btree ("task_label_id");--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD CONSTRAINT "github_sync_op_kind_check" CHECK ("github_sync_op"."kind" in ('issue_create','issue_push','issue_close','issue_labels','comment_push','comment_delete','issue_read','comments_read','feedback_issue','repo_read'));