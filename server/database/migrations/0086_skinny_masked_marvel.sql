CREATE TABLE "task_follower" (
	"task_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "task_follower_task_id_user_id_pk" PRIMARY KEY("task_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "task_reminder" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"due_date" date,
	"remind_at" timestamp NOT NULL,
	"sent_at" timestamp,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "task_reminder_kind_check" CHECK ("task_reminder"."kind" in ('due','custom')),
	CONSTRAINT "task_reminder_due_check" CHECK (("task_reminder"."kind" = 'due') = ("task_reminder"."due_date" is not null))
);
--> statement-breakpoint
ALTER TABLE "task_follower" ADD CONSTRAINT "task_follower_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_follower" ADD CONSTRAINT "task_follower_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_reminder" ADD CONSTRAINT "task_reminder_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_reminder" ADD CONSTRAINT "task_reminder_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_follower_user_idx" ON "task_follower" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_reminder_due_idx" ON "task_reminder" USING btree ("task_id","user_id","due_date") WHERE "task_reminder"."kind" = 'due';