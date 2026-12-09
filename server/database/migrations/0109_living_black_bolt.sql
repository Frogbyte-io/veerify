ALTER TABLE "task_image" DROP CONSTRAINT "task_image_task_id_task_id_fk";
--> statement-breakpoint
ALTER TABLE "task_image" ALTER COLUMN "task_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task_image" ADD CONSTRAINT "task_image_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE set null ON UPDATE no action;