CREATE TABLE "newsletter_consent_event" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"subscriber_id" text NOT NULL,
	"list_id" text NOT NULL,
	"action" text NOT NULL,
	"source" text NOT NULL,
	"source_detail" text,
	"consent_text" text,
	"consent_text_version" integer,
	"ip_hash" text,
	"user_agent" text,
	"api_key_id" text,
	"actor_user_id" text,
	"lawful_basis" text,
	"occurred_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "newsletter_list" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"public_id" text NOT NULL,
	"consent_text" text NOT NULL,
	"consent_text_version" integer DEFAULT 1 NOT NULL,
	"product_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed_origins" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"browser_signups_enabled" boolean DEFAULT false NOT NULL,
	"api_consent_allowed" boolean DEFAULT false NOT NULL,
	"show_on_public_site" boolean DEFAULT false NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "newsletter_subscriber" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"email" text NOT NULL,
	"email_hash" text NOT NULL,
	"name" text,
	"locale" text,
	"timezone" text,
	"contact_id" text,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "newsletter_subscription" (
	"subscriber_id" text NOT NULL,
	"list_id" text NOT NULL,
	"project_id" text NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"confirm_token_hash" text,
	"confirm_sent_at" timestamp,
	"confirmed_at" timestamp,
	"unsubscribed_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "newsletter_subscription_subscriber_id_list_id_pk" PRIMARY KEY("subscriber_id","list_id"),
	CONSTRAINT "newsletter_subscription_status_check" CHECK ("newsletter_subscription"."status" in ('pending','confirmed','unsubscribed'))
);
--> statement-breakpoint
ALTER TABLE "newsletter_consent_event" ADD CONSTRAINT "newsletter_consent_event_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_consent_event" ADD CONSTRAINT "newsletter_consent_event_subscriber_id_newsletter_subscriber_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."newsletter_subscriber"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_consent_event" ADD CONSTRAINT "newsletter_consent_event_list_id_newsletter_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."newsletter_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_consent_event" ADD CONSTRAINT "newsletter_consent_event_api_key_id_project_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."project_api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_consent_event" ADD CONSTRAINT "newsletter_consent_event_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_list" ADD CONSTRAINT "newsletter_list_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_list" ADD CONSTRAINT "newsletter_list_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_subscriber" ADD CONSTRAINT "newsletter_subscriber_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_subscriber" ADD CONSTRAINT "newsletter_subscriber_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_subscription" ADD CONSTRAINT "newsletter_subscription_subscriber_id_newsletter_subscriber_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."newsletter_subscriber"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_subscription" ADD CONSTRAINT "newsletter_subscription_list_id_newsletter_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."newsletter_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_subscription" ADD CONSTRAINT "newsletter_subscription_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "newsletter_consent_event_subscriber_idx" ON "newsletter_consent_event" USING btree ("subscriber_id","occurred_at");--> statement-breakpoint
CREATE INDEX "newsletter_consent_event_project_idx" ON "newsletter_consent_event" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "newsletter_consent_event_list_idx" ON "newsletter_consent_event" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "newsletter_consent_event_api_key_idx" ON "newsletter_consent_event" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "newsletter_consent_event_actor_idx" ON "newsletter_consent_event" USING btree ("actor_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "newsletter_list_project_slug_idx" ON "newsletter_list" USING btree ("project_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "newsletter_list_public_id_idx" ON "newsletter_list" USING btree ("public_id");--> statement-breakpoint
CREATE INDEX "newsletter_list_created_by_idx" ON "newsletter_list" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "newsletter_subscriber_project_email_hash_idx" ON "newsletter_subscriber" USING btree ("project_id","email_hash");--> statement-breakpoint
CREATE INDEX "newsletter_subscriber_project_created_idx" ON "newsletter_subscriber" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "newsletter_subscriber_contact_idx" ON "newsletter_subscriber" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "newsletter_subscription_list_status_idx" ON "newsletter_subscription" USING btree ("list_id","status");--> statement-breakpoint
CREATE INDEX "newsletter_subscription_project_status_idx" ON "newsletter_subscription" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "newsletter_subscription_confirm_token_idx" ON "newsletter_subscription" USING btree ("confirm_token_hash");