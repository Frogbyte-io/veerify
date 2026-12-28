CREATE TABLE "marketing_report_link" (
	"id" text PRIMARY KEY NOT NULL,
	"site_id" text NOT NULL,
	"name" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_report_recipient" (
	"id" text PRIMARY KEY NOT NULL,
	"site_id" text NOT NULL,
	"user_id" text,
	"email" text,
	"unsubscribed_at" timestamp,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_report_schedule" (
	"site_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"frequency" text DEFAULT 'weekly' NOT NULL,
	"starts_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "marketing_report_link" ADD CONSTRAINT "marketing_report_link_site_id_marketing_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."marketing_site"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_report_link" ADD CONSTRAINT "marketing_report_link_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_report_recipient" ADD CONSTRAINT "marketing_report_recipient_site_id_marketing_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."marketing_site"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_report_recipient" ADD CONSTRAINT "marketing_report_recipient_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_report_schedule" ADD CONSTRAINT "marketing_report_schedule_site_id_marketing_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."marketing_site"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_report_link_site_idx" ON "marketing_report_link" USING btree ("site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_report_recipient_user_idx" ON "marketing_report_recipient" USING btree ("site_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_report_recipient_email_idx" ON "marketing_report_recipient" USING btree ("site_id","email");