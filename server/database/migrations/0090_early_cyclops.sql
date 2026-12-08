CREATE TABLE "github_repo_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"installation_row_id" text NOT NULL,
	"repo_id" bigint NOT NULL,
	"repo_full_name" text NOT NULL,
	"label_filter" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"access_lost_at" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD CONSTRAINT "github_repo_connection_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD CONSTRAINT "github_repo_connection_installation_row_id_github_installation_id_fk" FOREIGN KEY ("installation_row_id") REFERENCES "public"."github_installation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repo_connection" ADD CONSTRAINT "github_repo_connection_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "github_repo_connection_project_repo_idx" ON "github_repo_connection" USING btree ("project_id","repo_id");--> statement-breakpoint
CREATE UNIQUE INDEX "github_repo_connection_default_idx" ON "github_repo_connection" USING btree ("installation_row_id","repo_id") WHERE "github_repo_connection"."is_default";--> statement-breakpoint
CREATE INDEX "github_repo_connection_repo_idx" ON "github_repo_connection" USING btree ("repo_id");--> statement-breakpoint
CREATE INDEX "github_repo_connection_installation_idx" ON "github_repo_connection" USING btree ("installation_row_id");