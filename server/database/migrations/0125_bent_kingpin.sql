CREATE TABLE "task_plan_proposal" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"summary" text,
	"tasks_read" integer DEFAULT 0 NOT NULL,
	"changes" jsonb NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "task_plan_proposal_source_check" CHECK ("task_plan_proposal"."source" in ('ai','agent')),
	CONSTRAINT "task_plan_proposal_status_check" CHECK ("task_plan_proposal"."status" in ('open','applied','dismissed'))
);
--> statement-breakpoint
ALTER TABLE "task_plan_proposal" ADD CONSTRAINT "task_plan_proposal_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_plan_proposal" ADD CONSTRAINT "task_plan_proposal_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_plan_proposal" ADD CONSTRAINT "task_plan_proposal_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_plan_proposal_project_status_idx" ON "task_plan_proposal" USING btree ("project_id","status","created_at");