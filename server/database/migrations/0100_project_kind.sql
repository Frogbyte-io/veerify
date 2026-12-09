ALTER TABLE "project" ADD COLUMN "kind" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "project_workspace_kind_idx" ON "project" USING btree ("organization_id") WHERE "project"."kind" = 'workspace';--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_kind_check" CHECK ("project"."kind" in ('standard','workspace'));