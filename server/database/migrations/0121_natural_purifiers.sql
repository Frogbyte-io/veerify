ALTER TABLE "automation_rule_run" ADD COLUMN "event_key" text;--> statement-breakpoint
ALTER TABLE "support_outbound_delivery" ADD COLUMN "hold" jsonb;--> statement-breakpoint
ALTER TABLE "support_outbound_delivery" ADD COLUMN "released_at" timestamp;--> statement-breakpoint
ALTER TABLE "support_outbound_delivery" ADD COLUMN "follow_up_due_at" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_rule_run_rule_event_idx" ON "automation_rule_run" USING btree ("rule_id","event_key") WHERE "automation_rule_run"."event_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "support_outbound_delivery_held_idx" ON "support_outbound_delivery" USING btree ("next_attempt_at") WHERE "support_outbound_delivery"."hold" IS NOT NULL AND "support_outbound_delivery"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "support_outbound_delivery_follow_up_idx" ON "support_outbound_delivery" USING btree ("follow_up_due_at") WHERE "support_outbound_delivery"."follow_up_due_at" IS NOT NULL;