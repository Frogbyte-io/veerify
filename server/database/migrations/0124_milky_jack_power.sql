CREATE TABLE "task_blueprint" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"type" text DEFAULT 'task' NOT NULL,
	"priority" text DEFAULT 'none' NOT NULL,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" double precision NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_blueprint_type_check" CHECK ("task_blueprint"."type" in ('bug','story','task')),
	CONSTRAINT "task_blueprint_priority_check" CHECK ("task_blueprint"."priority" in ('none','low','medium','high','urgent'))
);
--> statement-breakpoint
CREATE TABLE "task_kit" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"position" double precision NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_kit_item" (
	"kit_id" text NOT NULL,
	"blueprint_id" text NOT NULL,
	"position" double precision NOT NULL,
	CONSTRAINT "task_kit_item_kit_id_blueprint_id_pk" PRIMARY KEY("kit_id","blueprint_id")
);
--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "blueprint_id" text;--> statement-breakpoint
ALTER TABLE "task_blueprint" ADD CONSTRAINT "task_blueprint_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_blueprint" ADD CONSTRAINT "task_blueprint_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_kit" ADD CONSTRAINT "task_kit_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_kit" ADD CONSTRAINT "task_kit_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_kit_item" ADD CONSTRAINT "task_kit_item_kit_id_task_kit_id_fk" FOREIGN KEY ("kit_id") REFERENCES "public"."task_kit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_kit_item" ADD CONSTRAINT "task_kit_item_blueprint_id_task_blueprint_id_fk" FOREIGN KEY ("blueprint_id") REFERENCES "public"."task_blueprint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_blueprint_org_idx" ON "task_blueprint" USING btree ("organization_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "task_kit_org_name_idx" ON "task_kit" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE INDEX "task_kit_item_blueprint_idx" ON "task_kit_item" USING btree ("blueprint_id");--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_blueprint_id_task_blueprint_id_fk" FOREIGN KEY ("blueprint_id") REFERENCES "public"."task_blueprint"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_blueprint_idx" ON "task" USING btree ("blueprint_id") WHERE "task"."blueprint_id" is not null;