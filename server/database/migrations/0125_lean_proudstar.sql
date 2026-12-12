ALTER TABLE "task" ADD COLUMN "description_summary" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "description_summary_hash" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "description_summary_at" timestamp;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "description_summary_tried_hash" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "description_summary_tried_at" timestamp;