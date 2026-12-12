CREATE TABLE "task_dependency" (
	"task_id" text NOT NULL,
	"needs_task_id" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "task_dependency_task_id_needs_task_id_pk" PRIMARY KEY("task_id","needs_task_id"),
	CONSTRAINT "task_dependency_self_check" CHECK ("task_dependency"."task_id" <> "task_dependency"."needs_task_id")
);
--> statement-breakpoint
ALTER TABLE "task" DROP CONSTRAINT "task_status_check";--> statement-breakpoint
ALTER TABLE "task_view_builtin" DROP CONSTRAINT "task_view_builtin_key_check";--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "waiting_reason" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "waiting_until" date;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "waiting_since" timestamp;--> statement-breakpoint
ALTER TABLE "task_dependency" ADD CONSTRAINT "task_dependency_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependency" ADD CONSTRAINT "task_dependency_needs_task_id_task_id_fk" FOREIGN KEY ("needs_task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependency" ADD CONSTRAINT "task_dependency_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_dependency_needs_idx" ON "task_dependency" USING btree ("needs_task_id");--> statement-breakpoint
CREATE INDEX "task_waiting_until_idx" ON "task" USING btree ("waiting_until") WHERE "task"."status" = 'waiting' and "task"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_status_check" CHECK ("task"."status" in ('backlog','todo','in_progress','waiting','review','done'));--> statement-breakpoint
ALTER TABLE "task_view_builtin" ADD CONSTRAINT "task_view_builtin_key_check" CHECK ("task_view_builtin"."builtin" in ('my','all','waiting'));