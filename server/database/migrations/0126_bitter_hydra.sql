CREATE TABLE "task_day_pick" (
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"task_id" text NOT NULL,
	"day" date NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "task_day_pick_user_id_organization_id_day_task_id_pk" PRIMARY KEY("user_id","organization_id","day","task_id")
);
--> statement-breakpoint
CREATE TABLE "task_suggestion_dismissal" (
	"user_id" text NOT NULL,
	"task_id" text NOT NULL,
	"reason_key" text NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "task_suggestion_dismissal_user_id_task_id_pk" PRIMARY KEY("user_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "task_view_builtin" DROP CONSTRAINT "task_view_builtin_key_check";--> statement-breakpoint
ALTER TABLE "task_day_pick" ADD CONSTRAINT "task_day_pick_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_day_pick" ADD CONSTRAINT "task_day_pick_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_day_pick" ADD CONSTRAINT "task_day_pick_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_suggestion_dismissal" ADD CONSTRAINT "task_suggestion_dismissal_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_suggestion_dismissal" ADD CONSTRAINT "task_suggestion_dismissal_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_day_pick_task_idx" ON "task_day_pick" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "task_day_pick_org_idx" ON "task_day_pick" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "task_suggestion_dismissal_task_idx" ON "task_suggestion_dismissal" USING btree ("task_id");--> statement-breakpoint
ALTER TABLE "task_view_builtin" ADD CONSTRAINT "task_view_builtin_key_check" CHECK ("task_view_builtin"."builtin" in ('my','all','waiting','focus'));