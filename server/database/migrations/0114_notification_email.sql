CREATE TABLE "notification_email_queue" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"notification_id" text,
	"type" text NOT NULL,
	"task_id" text,
	"due_date" date,
	"actor_name" text,
	"created_at" timestamp NOT NULL,
	"sent_at" timestamp,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "user_notification_email" (
	"user_id" text PRIMARY KEY NOT NULL,
	"address" text,
	"pending_address" text,
	"code_hash" text,
	"code_expires_at" timestamp,
	"code_attempts" integer DEFAULT 0 NOT NULL,
	"code_sent_at" timestamp,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification_email_queue" ADD CONSTRAINT "notification_email_queue_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_email_queue" ADD CONSTRAINT "notification_email_queue_notification_id_notification_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notification"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_email_queue" ADD CONSTRAINT "notification_email_queue_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notification_email" ADD CONSTRAINT "user_notification_email_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_email_queue_pending_idx" ON "notification_email_queue" USING btree ("user_id","created_at") WHERE "notification_email_queue"."sent_at" is null;--> statement-breakpoint
CREATE INDEX "notification_email_queue_sent_idx" ON "notification_email_queue" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "notification_email_queue_task_idx" ON "notification_email_queue" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "notification_email_queue_notification_idx" ON "notification_email_queue" USING btree ("notification_id");