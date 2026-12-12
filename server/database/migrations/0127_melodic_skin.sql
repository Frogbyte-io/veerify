CREATE TABLE "task_area" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"position" double precision NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_area_color_check" CHECK ("task_area"."color" in ('orange','teal','violet','green','slate','pink','olive','blue','red','amber')),
	CONSTRAINT "task_area_name_check" CHECK (char_length("task_area"."name") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "area_id" text;--> statement-breakpoint
ALTER TABLE "epic" ADD COLUMN "parent_epic_id" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "area_id" text;--> statement-breakpoint
ALTER TABLE "task_area" ADD CONSTRAINT "task_area_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_area" ADD CONSTRAINT "task_area_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_area_project_name_idx" ON "task_area" USING btree ("project_id",lower("name"));--> statement-breakpoint
CREATE INDEX "task_area_project_position_idx" ON "task_area" USING btree ("project_id","position");--> statement-breakpoint
ALTER TABLE "epic" ADD CONSTRAINT "epic_area_id_task_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."task_area"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "epic" ADD CONSTRAINT "epic_parent_epic_id_epic_id_fk" FOREIGN KEY ("parent_epic_id") REFERENCES "public"."epic"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_area_id_task_area_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."task_area"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "epic_parent_idx" ON "epic" USING btree ("parent_epic_id");--> statement-breakpoint
CREATE INDEX "epic_area_idx" ON "epic" USING btree ("area_id");--> statement-breakpoint
CREATE INDEX "task_area_idx" ON "task" USING btree ("area_id");--> statement-breakpoint
ALTER TABLE "epic" ADD CONSTRAINT "epic_parent_check" CHECK ("epic"."parent_epic_id" is null or "epic"."parent_epic_id" <> "epic"."id");