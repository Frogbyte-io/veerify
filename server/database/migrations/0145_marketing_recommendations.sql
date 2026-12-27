CREATE TABLE "marketing_recommendation" (
	"id" text PRIMARY KEY NOT NULL,
	"site_id" text NOT NULL,
	"key" text NOT NULL,
	"rule" text NOT NULL,
	"title" text NOT NULL,
	"evidence" text NOT NULL,
	"impact" integer NOT NULL,
	"effort" integer NOT NULL,
	"confidence" double precision NOT NULL,
	"action_url" text NOT NULL,
	"weight" double precision NOT NULL,
	"subjects" text[] DEFAULT '{}'::text[] NOT NULL,
	"data_at" timestamp NOT NULL,
	"ai_evidence" text,
	"ai_evidence_for" text,
	"status" text DEFAULT 'open' NOT NULL,
	"snoozed_until" timestamp,
	"decided_weight" double precision,
	"decided_subjects" text[],
	"closed_at" timestamp,
	"closed_by" text,
	"updated_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "marketing_site" ADD COLUMN "ai_recommendations" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "marketing_recommendation" ADD CONSTRAINT "marketing_recommendation_site_id_marketing_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."marketing_site"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_recommendation" ADD CONSTRAINT "marketing_recommendation_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_recommendation_site_key_idx" ON "marketing_recommendation" USING btree ("site_id","key");