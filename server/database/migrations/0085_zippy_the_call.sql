ALTER TABLE "task" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_dates_check" CHECK ("task"."start_date" is null or "task"."due_date" is null or "task"."start_date" <= "task"."due_date");