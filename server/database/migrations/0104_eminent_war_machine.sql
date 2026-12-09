ALTER TABLE "conversation_message" ADD COLUMN "ingested_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_event_delivery" ADD COLUMN "generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_event_subscription" ADD COLUMN "generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "conversation_message_ingested_idx" ON "conversation_message" USING btree ("ingested_at","id");