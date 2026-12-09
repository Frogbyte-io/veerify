ALTER TABLE "conversation_message" ALTER COLUMN "ingested_at" SET DATA TYPE timestamp (3);--> statement-breakpoint
ALTER TABLE "conversation_message" ALTER COLUMN "ingested_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "oauth_event_watermark" ADD COLUMN "sweep" jsonb;