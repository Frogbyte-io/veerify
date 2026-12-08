ALTER TABLE "github_sync_op" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "github_sync_op" ADD COLUMN "last_status" integer;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "sync_error" text;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "sync_error_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "fingerprint" jsonb;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "next_read_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "read_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "task_github_issue" ADD COLUMN "comments_full_read_at" timestamp;--> statement-breakpoint
CREATE INDEX "task_github_issue_next_read_idx" ON "task_github_issue" USING btree ("next_read_at");