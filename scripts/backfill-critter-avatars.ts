import { Client } from 'pg'
import { createDatabaseConnectionConfig } from '../server/database/connection-config'
import 'dotenv/config'

/**
 * Gives every user without an avatar their default critter (`defaultCritterSeed` in server/services/user-avatar.ts:
 * the first 10 hex characters of md5('critter:' || id), Flat). Runs after every migrate; only touches `image IS NULL`,
 * so it is a no-op once done, and new users get a critter at sign-up (lib/auth.ts).
 */
async function main() {
  const clientConfig = { ...createDatabaseConnectionConfig() }
  delete clientConfig.connectionString
  const client = new Client(clientConfig)
  await client.connect()
  try {
    // In batches, so no deploy holds many user rows locked at once.
    let total = 0
    while (true) {
      const result = await client.query(
        `UPDATE "user"
            SET image = '/api/avatars/critter/flat/' || substr(md5('critter:' || id), 1, 10) || '.svg'
          WHERE id IN (SELECT id FROM "user" WHERE image IS NULL LIMIT 500 FOR UPDATE SKIP LOCKED)`
      )
      total += result.rowCount || 0
      if (!result.rowCount) break
    }
    if (total) console.log(`[critters] gave ${total} user(s) a critter avatar`)
  } finally {
    await client.end()
  }
}

main().catch((error) => {
  console.error('[critters] backfill failed:', error instanceof Error ? error.message : error)
  process.exit(1)
})
