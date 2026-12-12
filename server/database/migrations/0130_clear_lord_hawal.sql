CREATE TABLE "task_meeting" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"started_by_user_id" text,
	"started_at" timestamp NOT NULL,
	"ended_at" timestamp,
	"since" timestamp NOT NULL,
	"agenda" jsonb NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"in_flight" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_meeting_settings" (
	"project_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"weekday" integer NOT NULL,
	"time" text NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_meeting_settings_weekday_check" CHECK ("task_meeting_settings"."weekday" between 0 and 6),
	CONSTRAINT "task_meeting_settings_time_check" CHECK ("task_meeting_settings"."time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
ALTER TABLE "task_meeting" ADD CONSTRAINT "task_meeting_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_meeting" ADD CONSTRAINT "task_meeting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_meeting" ADD CONSTRAINT "task_meeting_started_by_user_id_user_id_fk" FOREIGN KEY ("started_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_meeting_settings" ADD CONSTRAINT "task_meeting_settings_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_meeting_settings" ADD CONSTRAINT "task_meeting_settings_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_meeting_open_idx" ON "task_meeting" USING btree ("project_id") WHERE "task_meeting"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "task_meeting_project_idx" ON "task_meeting" USING btree ("project_id","started_at");