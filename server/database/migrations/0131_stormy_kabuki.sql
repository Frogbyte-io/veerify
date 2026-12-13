ALTER TABLE "task_area" ADD COLUMN "agents" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "task_blueprint" ADD COLUMN "area_name" text;