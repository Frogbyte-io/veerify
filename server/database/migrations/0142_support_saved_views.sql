CREATE TABLE "support_saved_view" (
	"id" text PRIMARY KEY NOT NULL,
	"inbox_id" text NOT NULL,
	"owner_user_id" text,
	"shared" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"filters" jsonb NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "support_saved_view" ADD CONSTRAINT "support_saved_view_inbox_id_support_inbox_id_fk" FOREIGN KEY ("inbox_id") REFERENCES "public"."support_inbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_saved_view" ADD CONSTRAINT "support_saved_view_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_saved_view_inbox_idx" ON "support_saved_view" USING btree ("inbox_id","owner_user_id");