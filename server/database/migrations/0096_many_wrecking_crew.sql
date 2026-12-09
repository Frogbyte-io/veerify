ALTER TABLE "github_repo_connection" ADD COLUMN "since_swept_at" timestamp;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "since_cursor" jsonb;