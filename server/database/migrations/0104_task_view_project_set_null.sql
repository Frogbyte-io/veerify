ALTER TABLE "task_view" DROP CONSTRAINT "task_view_project_id_project_id_fk";
--> statement-breakpoint
ALTER TABLE "task_view" ADD CONSTRAINT "task_view_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE set null ON UPDATE no action;