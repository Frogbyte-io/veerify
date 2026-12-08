CREATE TABLE "task_label" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_label_color_check" CHECK ("task_label"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "task_label_name_check" CHECK (char_length("task_label"."name") between 1 and 50)
);
--> statement-breakpoint
CREATE TABLE "task_label_assignment" (
	"task_id" text NOT NULL,
	"label_id" text NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "task_label_assignment_task_id_label_id_pk" PRIMARY KEY("task_id","label_id")
);
--> statement-breakpoint
ALTER TABLE "task_label" ADD CONSTRAINT "task_label_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_label" ADD CONSTRAINT "task_label_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_label_assignment" ADD CONSTRAINT "task_label_assignment_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_label_assignment" ADD CONSTRAINT "task_label_assignment_label_id_task_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."task_label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_label_project_name_idx" ON "task_label" USING btree ("project_id",lower("name"));--> statement-breakpoint
CREATE INDEX "task_label_assignment_label_idx" ON "task_label_assignment" USING btree ("label_id");