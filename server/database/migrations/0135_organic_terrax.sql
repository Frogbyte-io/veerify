CREATE TABLE "feedback_status_change" (
	"id" text PRIMARY KEY NOT NULL,
	"feedback_id" text NOT NULL,
	"from_status" text NOT NULL,
	"to_status" text NOT NULL,
	"source" text NOT NULL,
	"actor_user_id" text,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "feedback_status_change_source_check" CHECK ("feedback_status_change"."source" in ('user','github','import'))
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "hidden_feedback_statuses" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_status_change" ADD CONSTRAINT "feedback_status_change_feedback_id_feedback_id_fk" FOREIGN KEY ("feedback_id") REFERENCES "public"."feedback"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_status_change" ADD CONSTRAINT "feedback_status_change_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_status_change_feedback_created_at_idx" ON "feedback_status_change" USING btree ("feedback_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_status_change_actor_idx" ON "feedback_status_change" USING btree ("actor_user_id");