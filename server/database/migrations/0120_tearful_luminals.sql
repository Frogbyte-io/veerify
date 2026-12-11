CREATE TABLE "task_github_pull_request" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"repo_id" bigint NOT NULL,
	"repo_full_name" text NOT NULL,
	"pr_number" integer NOT NULL,
	"pr_node_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"draft" boolean DEFAULT false NOT NULL,
	"head_ref" text DEFAULT '' NOT NULL,
	"matched_by" text NOT NULL,
	"remote_updated_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_github_pull_request_state_check" CHECK ("task_github_pull_request"."state" in ('open','closed','merged')),
	CONSTRAINT "task_github_pull_request_matched_check" CHECK ("task_github_pull_request"."matched_by" in ('issue','key'))
);
--> statement-breakpoint
ALTER TABLE "task_github_pull_request" ADD CONSTRAINT "task_github_pull_request_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_github_pull_request_task_pr_idx" ON "task_github_pull_request" USING btree ("task_id","repo_id","pr_number");--> statement-breakpoint
CREATE INDEX "task_github_pull_request_repo_pr_idx" ON "task_github_pull_request" USING btree ("repo_id","pr_number");