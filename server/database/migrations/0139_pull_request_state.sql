CREATE TABLE "github_pull_request_state" (
	"organization_id" text NOT NULL,
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"remote_updated_at" timestamp NOT NULL,
	"content_hash" text NOT NULL,
	"read_needed" boolean DEFAULT false NOT NULL,
	"read_token" text,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "github_pull_request_state_organization_id_repo_id_pr_number_pk" PRIMARY KEY("organization_id","repo_id","pr_number")
);
--> statement-breakpoint
ALTER TABLE "github_pull_request_state" ADD CONSTRAINT "github_pull_request_state_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_pull_request_state_updated_idx" ON "github_pull_request_state" USING btree ("updated_at");