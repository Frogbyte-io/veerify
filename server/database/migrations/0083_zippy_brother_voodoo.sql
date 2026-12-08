CREATE TABLE "task_key_redirect" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"project_id" text,
	"owner_user_id" text,
	"number" integer NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "task_key_redirect_space_check" CHECK (("task_key_redirect"."project_id" is null) <> ("task_key_redirect"."owner_user_id" is null))
);
--> statement-breakpoint
CREATE TABLE "task_personal_counter" (
	"user_id" text PRIMARY KEY NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_project_settings" DROP CONSTRAINT "task_project_settings_key_check";--> statement-breakpoint
ALTER TABLE "task" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "owner_user_id" text;--> statement-breakpoint
ALTER TABLE "task_key_redirect" ADD CONSTRAINT "task_key_redirect_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_key_redirect" ADD CONSTRAINT "task_key_redirect_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_key_redirect" ADD CONSTRAINT "task_key_redirect_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_personal_counter" ADD CONSTRAINT "task_personal_counter_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_key_redirect_project_idx" ON "task_key_redirect" USING btree ("project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "task_key_redirect_owner_idx" ON "task_key_redirect" USING btree ("owner_user_id","number");--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_owner_number_idx" ON "task" USING btree ("owner_user_id","number");--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_space_check" CHECK (("task"."project_id" is null) <> ("task"."owner_user_id" is null));--> statement-breakpoint
ALTER TABLE "task_project_settings" ADD CONSTRAINT "task_project_settings_key_check" CHECK ("task_project_settings"."key" ~ '^[A-Z][A-Z0-9]{1,9}$' and "task_project_settings"."key" <> 'ME');