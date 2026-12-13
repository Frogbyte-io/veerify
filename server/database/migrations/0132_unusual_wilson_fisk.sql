CREATE TABLE "epic_activity" (
	"id" text PRIMARY KEY NOT NULL,
	"epic_id" text NOT NULL,
	"actor_user_id" text,
	"kind" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "epic_comment" (
	"id" text PRIMARY KEY NOT NULL,
	"epic_id" text NOT NULL,
	"author_user_id" text,
	"kind" text DEFAULT 'comment' NOT NULL,
	"meeting_id" text,
	"body" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"deleted_at" timestamp,
	CONSTRAINT "epic_comment_kind_check" CHECK ("epic_comment"."kind" in ('comment','recap')),
	CONSTRAINT "epic_comment_recap_check" CHECK (("epic_comment"."kind" = 'recap') = ("epic_comment"."meeting_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "lead_user_id" text;--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "description_summary" text;--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "description_summary_hash" text;--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "description_summary_at" timestamp;--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "description_summary_tried_hash" text;--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "description_summary_tried_at" timestamp;--> statement-breakpoint
ALTER TABLE "task_image" ADD COLUMN "epic_id" text;--> statement-breakpoint
ALTER TABLE "epic_activity" ADD CONSTRAINT "epic_activity_epic_id_epic_id_fk" FOREIGN KEY ("epic_id") REFERENCES "public"."epic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "epic_activity" ADD CONSTRAINT "epic_activity_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "epic_comment" ADD CONSTRAINT "epic_comment_epic_id_epic_id_fk" FOREIGN KEY ("epic_id") REFERENCES "public"."epic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "epic_comment" ADD CONSTRAINT "epic_comment_author_user_id_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "epic_activity_epic_idx" ON "epic_activity" USING btree ("epic_id","created_at");--> statement-breakpoint
CREATE INDEX "epic_comment_epic_idx" ON "epic_comment" USING btree ("epic_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "epic_comment_recap_idx" ON "epic_comment" USING btree ("epic_id","meeting_id") WHERE "epic_comment"."kind" = 'recap';--> statement-breakpoint
ALTER TABLE "epic" ADD CONSTRAINT "epic_lead_user_id_user_id_fk" FOREIGN KEY ("lead_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_image" ADD CONSTRAINT "task_image_epic_id_epic_id_fk" FOREIGN KEY ("epic_id") REFERENCES "public"."epic"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "epic_lead_idx" ON "epic" USING btree ("lead_user_id");--> statement-breakpoint
CREATE INDEX "task_image_epic_idx" ON "task_image" USING btree ("epic_id");