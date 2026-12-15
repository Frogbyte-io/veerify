CREATE TABLE "order_address" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"label" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_item" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"url" text,
	"store_key" text,
	"image_url" text,
	"unit_price_minor" integer,
	"currency" text DEFAULT 'NOK' NOT NULL,
	"price_checked_at" timestamp,
	"quantity" integer DEFAULT 1 NOT NULL,
	"needed" boolean DEFAULT false NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"for_label" text,
	"address_id" text,
	"payer_id" text,
	"requested_by_user_id" text,
	"status" text DEFAULT 'wanted' NOT NULL,
	"claimed_by_user_id" text,
	"claimed_at" timestamp,
	"ordered_by_user_id" text,
	"ordered_at" timestamp,
	"order_number" text,
	"received_at" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "order_item_status_check" CHECK ("order_item"."status" in ('wanted','ordered','received')),
	CONSTRAINT "order_item_quantity_check" CHECK ("order_item"."quantity" between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "order_payer" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_project_default" (
	"project_id" text PRIMARY KEY NOT NULL,
	"address_id" text,
	"payer_id" text,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_address" ADD CONSTRAINT "order_address_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_address" ADD CONSTRAINT "order_address_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_address_id_order_address_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."order_address"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_payer_id_order_payer_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."order_payer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_requested_by_user_id_user_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_claimed_by_user_id_user_id_fk" FOREIGN KEY ("claimed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_ordered_by_user_id_user_id_fk" FOREIGN KEY ("ordered_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payer" ADD CONSTRAINT "order_payer_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payer" ADD CONSTRAINT "order_payer_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_project_default" ADD CONSTRAINT "order_project_default_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_project_default" ADD CONSTRAINT "order_project_default_address_id_order_address_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."order_address"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_project_default" ADD CONSTRAINT "order_project_default_payer_id_order_payer_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."order_payer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_address_org_idx" ON "order_address" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "order_item_project_status_idx" ON "order_item" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "order_item_address_idx" ON "order_item" USING btree ("address_id");--> statement-breakpoint
CREATE INDEX "order_item_payer_idx" ON "order_item" USING btree ("payer_id");--> statement-breakpoint
CREATE INDEX "order_payer_org_idx" ON "order_payer" USING btree ("organization_id");