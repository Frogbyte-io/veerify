ALTER TABLE "oauth_event_delivery" ADD COLUMN "claim_token" text;--> statement-breakpoint
ALTER TABLE "oauth_event_subscription" ADD COLUMN "project_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_event_subscription" ADD COLUMN "include_personal" boolean DEFAULT false NOT NULL;