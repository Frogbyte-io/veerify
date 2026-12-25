ALTER TABLE "automation_rule_run" DROP CONSTRAINT "automation_rule_run_status_check";--> statement-breakpoint
ALTER TABLE "automation_rule_run" ADD COLUMN "progress" jsonb;--> statement-breakpoint
ALTER TABLE "automation_rule_run" ADD CONSTRAINT "automation_rule_run_status_check" CHECK ("automation_rule_run"."status" in ('running','applied','skipped','failed'));