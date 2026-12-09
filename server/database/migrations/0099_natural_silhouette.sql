ALTER TABLE "github_repo_connection" ADD COLUMN "sync_direction" text DEFAULT 'both' NOT NULL;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "default_type" text;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD COLUMN "default_priority" text;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD CONSTRAINT "github_repo_connection_direction_check" CHECK ("github_repo_connection"."sync_direction" in ('both','from_github'));