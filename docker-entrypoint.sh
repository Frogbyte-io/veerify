#!/bin/sh
set -e

run_migrations() {
  echo "[migration] Running database migrations..."
  node_modules/.bin/drizzle-kit migrate
  echo "[migration] Running idempotent legacy-domain backfill..."
  node_modules/.bin/tsx scripts/backfill-project-domains.ts
  echo "[migration] Giving users without an avatar a critter..."
  node_modules/.bin/tsx scripts/backfill-critter-avatars.ts
  echo "[migration] Migrations and backfill complete."
}

if [ "${1:-}" = "migrate" ]; then
  run_migrations
  exit 0
fi

# Single-container hosts (Coolify production) have no separate migrate step: they set
# MIGRATE_ON_START=true so every start migrates before the server listens.
if [ "${MIGRATE_ON_START:-}" = "true" ]; then
  run_migrations
fi

exec "$@"
