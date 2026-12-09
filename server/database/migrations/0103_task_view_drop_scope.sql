DROP INDEX "task_view_tabs_idx";--> statement-breakpoint
CREATE INDEX "task_view_list_idx" ON "task_view" USING btree ("organization_id","position");--> statement-breakpoint
ALTER TABLE "task_view" DROP COLUMN "scope";