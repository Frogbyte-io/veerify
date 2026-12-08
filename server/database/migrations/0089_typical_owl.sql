CREATE TABLE "github_installation_state" (
	"installation_id" bigint PRIMARY KEY NOT NULL,
	"deleted_at" timestamp,
	"suspended_at" timestamp,
	"updated_at" timestamp NOT NULL
);
