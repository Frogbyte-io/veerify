CREATE TABLE "task_view" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text,
	"scope" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"position" double precision NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_view_scope_check" CHECK ("task_view"."scope" in ('project','all','mine')),
	CONSTRAINT "task_view_visibility_check" CHECK ("task_view"."visibility" in ('private','workspace')),
	CONSTRAINT "task_view_project_check" CHECK (("task_view"."scope" = 'project') = ("task_view"."project_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "task_view" ADD CONSTRAINT "task_view_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_view" ADD CONSTRAINT "task_view_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_view" ADD CONSTRAINT "task_view_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_view_tabs_idx" ON "task_view" USING btree ("organization_id","scope","project_id");