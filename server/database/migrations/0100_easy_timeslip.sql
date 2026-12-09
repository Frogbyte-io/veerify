CREATE TABLE "oauth_app_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text,
	"allow_inbox_send" boolean DEFAULT true NOT NULL,
	"updated_by_user_id" text,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "oauth_app_policy" ADD CONSTRAINT "oauth_app_policy_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_app_policy" ADD CONSTRAINT "oauth_app_policy_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_app_policy" ADD CONSTRAINT "oauth_app_policy_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_app_policy_workspace_idx" ON "oauth_app_policy" USING btree ("organization_id") WHERE "oauth_app_policy"."project_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_app_policy_project_idx" ON "oauth_app_policy" USING btree ("project_id");