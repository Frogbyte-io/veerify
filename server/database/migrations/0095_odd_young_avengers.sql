ALTER TABLE "task_github_comment" DROP CONSTRAINT "task_github_comment_state_check";--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "visibility_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD COLUMN "last_status" integer;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD COLUMN "lease_token" text;--> statement-breakpoint
ALTER TABLE "task_github_comment" ADD COLUMN "post_attempt_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_comment" ADD COLUMN "post_attempt_by" text;--> statement-breakpoint
ALTER TABLE "task_github_comment" ADD COLUMN "post_attempt_id" text;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "sync_error" text;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "sync_error_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "comment_sync_error" text;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "comment_sync_error_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "push_in_flight" jsonb;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "fingerprint" jsonb;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "next_read_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "read_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "comments_full_read_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "create_attempt_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "create_attempt_by" text;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "create_attempt_id" text;--> statement-breakpoint
CREATE INDEX "task_github_issue_next_read_idx" ON "task_github_issue" USING btree ("next_read_at");--> statement-breakpoint
ALTER TABLE "task_github_comment" ADD CONSTRAINT "task_github_comment_state_check" CHECK ("task_github_comment"."state" in ('pending','linked','deleting','deleted'));