CREATE TABLE "task_view_builtin" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"builtin" text NOT NULL,
	"user_id" text,
	"config" jsonb NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_view_builtin_one_idx" UNIQUE NULLS NOT DISTINCT("organization_id","builtin","user_id"),
	CONSTRAINT "task_view_builtin_key_check" CHECK ("task_view_builtin"."builtin" in ('my','all'))
);
--> statement-breakpoint
ALTER TABLE "task_view_builtin" ADD CONSTRAINT "task_view_builtin_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_view_builtin" ADD CONSTRAINT "task_view_builtin_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;