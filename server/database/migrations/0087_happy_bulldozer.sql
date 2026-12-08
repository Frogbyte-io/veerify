ALTER TABLE "task" ADD COLUMN "recurrence" jsonb;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "previous_task_id" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "inbox_conversation_id" text;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_previous_task_id_task_id_fk" FOREIGN KEY ("previous_task_id") REFERENCES "public"."task"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_inbox_conversation_id_conversation_id_fk" FOREIGN KEY ("inbox_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_previous_task_idx" ON "task" USING btree ("previous_task_id");--> statement-breakpoint
CREATE INDEX "task_inbox_conversation_idx" ON "task" USING btree ("inbox_conversation_id");--> statement-breakpoint
CREATE INDEX "task_reminder_pending_idx" ON "task_reminder" USING btree ("remind_at") WHERE "task_reminder"."sent_at" is null;