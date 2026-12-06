CREATE TABLE "status_alert_subscriber" (
	"project_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "status_alert_subscriber_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "status_check" (
	"id" text PRIMARY KEY NOT NULL,
	"monitor_id" text NOT NULL,
	"checked_at" timestamp NOT NULL,
	"ok" boolean NOT NULL,
	"latency_ms" integer,
	"status_code" integer,
	"message" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "status_check_hourly" (
	"monitor_id" text NOT NULL,
	"hour" timestamp NOT NULL,
	"checks" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"latency_sum_ms" integer DEFAULT 0 NOT NULL,
	"latency_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "status_check_hourly_monitor_id_hour_pk" PRIMARY KEY("monitor_id","hour")
);
--> statement-breakpoint
CREATE TABLE "status_incident" (
	"id" text PRIMARY KEY NOT NULL,
	"monitor_id" text NOT NULL,
	"project_id" text NOT NULL,
	"started_at" timestamp NOT NULL,
	"resolved_at" timestamp,
	"resolution" text,
	"cause" text NOT NULL,
	"last_notified_at" timestamp,
	"recovery_notified_at" timestamp,
	"acknowledged_at" timestamp,
	"acknowledged_by_user_id" text,
	CONSTRAINT "status_incident_resolution_check" CHECK ("status_incident"."resolution" is null or "status_incident"."resolution" in ('recovered','paused','deleted')),
	CONSTRAINT "status_incident_resolved_check" CHECK (("status_incident"."resolved_at" is null) = ("status_incident"."resolution" is null))
);
--> statement-breakpoint
CREATE TABLE "status_monitor" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"interval_seconds" integer DEFAULT 60 NOT NULL,
	"failure_threshold" integer DEFAULT 3 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"email_alerts" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_checked_at" timestamp,
	"next_check_at" timestamp NOT NULL,
	"last_result" jsonb,
	"status_changed_at" timestamp,
	"heartbeat_token" text,
	"last_heartbeat_at" timestamp,
	"claimed_until" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "status_monitor_project_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "status_monitor_type_check" CHECK ("status_monitor"."type" in ('http','provider_status','ssl','smtp','imap','domain','heartbeat','mail_delivery')),
	CONSTRAINT "status_monitor_status_check" CHECK ("status_monitor"."status" in ('pending','up','down','paused')),
	CONSTRAINT "status_monitor_interval_check" CHECK ("status_monitor"."interval_seconds" between 60 and 604800),
	CONSTRAINT "status_monitor_threshold_check" CHECK ("status_monitor"."failure_threshold" between 1 and 10),
	CONSTRAINT "status_monitor_failures_check" CHECK ("status_monitor"."consecutive_failures" >= 0)
);
--> statement-breakpoint
ALTER TABLE "discord_webhook" ADD COLUMN "mention_on_down" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "status_alert_subscriber" ADD CONSTRAINT "status_alert_subscriber_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_alert_subscriber" ADD CONSTRAINT "status_alert_subscriber_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_check" ADD CONSTRAINT "status_check_monitor_id_status_monitor_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."status_monitor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_check_hourly" ADD CONSTRAINT "status_check_hourly_monitor_id_status_monitor_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."status_monitor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_incident" ADD CONSTRAINT "status_incident_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_incident" ADD CONSTRAINT "status_incident_acknowledged_by_user_id_user_id_fk" FOREIGN KEY ("acknowledged_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_incident" ADD CONSTRAINT "status_incident_project_monitor_fk" FOREIGN KEY ("project_id","monitor_id") REFERENCES "public"."status_monitor"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_monitor" ADD CONSTRAINT "status_monitor_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_monitor" ADD CONSTRAINT "status_monitor_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "status_alert_subscriber_user_idx" ON "status_alert_subscriber" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "status_check_monitor_checked_idx" ON "status_check" USING btree ("monitor_id","checked_at");--> statement-breakpoint
CREATE INDEX "status_check_checked_idx" ON "status_check" USING btree ("checked_at");--> statement-breakpoint
CREATE INDEX "status_check_hourly_hour_idx" ON "status_check_hourly" USING btree ("hour");--> statement-breakpoint
CREATE INDEX "status_incident_monitor_started_idx" ON "status_incident" USING btree ("monitor_id","started_at");--> statement-breakpoint
CREATE INDEX "status_incident_project_started_idx" ON "status_incident" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "status_incident_open_idx" ON "status_incident" USING btree ("resolved_at");--> statement-breakpoint
CREATE INDEX "status_incident_acknowledged_by_idx" ON "status_incident" USING btree ("acknowledged_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "status_incident_one_open_idx" ON "status_incident" USING btree ("monitor_id") WHERE "status_incident"."resolved_at" IS NULL;--> statement-breakpoint
CREATE INDEX "status_monitor_due_idx" ON "status_monitor" USING btree ("paused","next_check_at");--> statement-breakpoint
CREATE UNIQUE INDEX "status_monitor_heartbeat_token_idx" ON "status_monitor" USING btree ("heartbeat_token");--> statement-breakpoint
CREATE INDEX "status_monitor_created_by_idx" ON "status_monitor" USING btree ("created_by_user_id");