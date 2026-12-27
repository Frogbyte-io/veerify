CREATE TABLE "order_purchase" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"store_key" text,
	"order_number" text,
	"ordered_by_user_id" text,
	"ordered_at" timestamp NOT NULL,
	"address_id" text,
	"payer_id" text
);
--> statement-breakpoint
CREATE TABLE "order_shipment" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"tracking_number" text NOT NULL,
	"carrier" text,
	"item_ids" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expected_at" timestamp,
	"delivered_at" timestamp,
	"source" text DEFAULT 'manual' NOT NULL,
	"tracking_state" text DEFAULT 'new' NOT NULL,
	"tracking_error" text,
	"provider_carrier" integer,
	"next_check_at" timestamp NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_mail_address" DROP CONSTRAINT "project_mail_address_behaviour_check";--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "order_id" text;--> statement-breakpoint
ALTER TABLE "order_purchase" ADD CONSTRAINT "order_purchase_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_purchase" ADD CONSTRAINT "order_purchase_ordered_by_user_id_user_id_fk" FOREIGN KEY ("ordered_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_purchase" ADD CONSTRAINT "order_purchase_address_id_order_address_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."order_address"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_purchase" ADD CONSTRAINT "order_purchase_payer_id_order_payer_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."order_payer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_shipment" ADD CONSTRAINT "order_shipment_order_id_order_purchase_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order_purchase"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_shipment" ADD CONSTRAINT "order_shipment_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_purchase_org_idx" ON "order_purchase" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "order_shipment_order_number_unique" ON "order_shipment" USING btree ("order_id","tracking_number");--> statement-breakpoint
CREATE INDEX "order_shipment_due_idx" ON "order_shipment" USING btree ("tracking_state","next_check_at");--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_order_id_order_purchase_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order_purchase"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_item_order_idx" ON "order_item" USING btree ("order_id");--> statement-breakpoint
ALTER TABLE "project_mail_address" ADD CONSTRAINT "project_mail_address_behaviour_check" CHECK ("project_mail_address"."behaviour" in ('mail','helpdesk','orders'));