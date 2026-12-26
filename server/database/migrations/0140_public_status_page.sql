ALTER TABLE "status_monitor" ADD COLUMN "public_visible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "status_monitor" ADD COLUMN "public_name" text;--> statement-breakpoint
ALTER TABLE "status_monitor" ADD CONSTRAINT "status_monitor_public_name_check" CHECK (not "status_monitor"."public_visible" or "status_monitor"."public_name" is not null);