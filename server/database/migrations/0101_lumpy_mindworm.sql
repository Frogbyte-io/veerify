CREATE TABLE "oauth_event_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"subscription_id" text NOT NULL,
	"source_key" text NOT NULL,
	"name" text NOT NULL,
	"data" jsonb NOT NULL,
	"check" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp NOT NULL,
	"last_status" integer,
	"last_error" text,
	"delivered_at" timestamp,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_event_subscription" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"grant_id" text NOT NULL,
	"name" text NOT NULL,
	"arguments" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"callback_url" text NOT NULL,
	"encrypted_secret" text NOT NULL,
	"encrypted_previous_secret" text,
	"previous_secret_until" timestamp,
	"refresh_before" timestamp NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"disabled_reason" text,
	"last_delivered_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_event_watermark" (
	"source" text PRIMARY KEY NOT NULL,
	"position" timestamp NOT NULL,
	"ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "oauth_event_delivery" ADD CONSTRAINT "oauth_event_delivery_subscription_id_oauth_event_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."oauth_event_subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_event_subscription" ADD CONSTRAINT "oauth_event_subscription_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_event_subscription" ADD CONSTRAINT "oauth_event_subscription_client_id_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_event_subscription" ADD CONSTRAINT "oauth_event_subscription_grant_id_oauth_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_event_delivery_source_idx" ON "oauth_event_delivery" USING btree ("subscription_id","source_key");--> statement-breakpoint
CREATE INDEX "oauth_event_delivery_due_idx" ON "oauth_event_delivery" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "oauth_event_subscription_name_idx" ON "oauth_event_subscription" USING btree ("name","active");--> statement-breakpoint
CREATE INDEX "oauth_event_subscription_grant_idx" ON "oauth_event_subscription" USING btree ("grant_id");