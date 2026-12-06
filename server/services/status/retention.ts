import { sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'

/** Raw checks are kept 7 days; hourly rollups and resolved incidents 90 days. Open incidents are never pruned. */
export const RAW_CHECK_RETENTION_DAYS = 7
export const ROLLUP_RETENTION_DAYS = 90

const DAY_MS = 86_400_000
/** Rows per delete statement, so a backlog after missed runs never becomes one huge delete. */
const PRUNE_BATCH = 5_000
/** Batches per table per run; anything left waits for the next hourly run. */
const MAX_BATCHES = 200

/** Deletes rows matching `where` in batches of `PRUNE_BATCH`; returns how many went. */
async function pruneInBatches(table: string, where: ReturnType<typeof sql>): Promise<number> {
  let total = 0
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const result = await db.execute(sql`
      DELETE FROM ${sql.identifier(table)} WHERE ctid IN (
        SELECT ctid FROM ${sql.identifier(table)} WHERE ${where} LIMIT ${PRUNE_BATCH}
      )
    `)
    const deleted = result.rowCount ?? 0
    total += deleted
    if (deleted < PRUNE_BATCH) break
  }
  return total
}

export async function pruneStatusHistory(now = new Date()) {
  const rawCutoff = new Date(now.getTime() - RAW_CHECK_RETENTION_DAYS * DAY_MS).toISOString()
  const rollupCutoff = new Date(now.getTime() - ROLLUP_RETENTION_DAYS * DAY_MS).toISOString()
  const checks = await pruneInBatches('status_check', sql`checked_at < ${rawCutoff}::timestamp`)
  const hours = await pruneInBatches('status_check_hourly', sql`hour < ${rollupCutoff}::timestamp`)
  const incidents = await pruneInBatches(
    'status_incident',
    sql`resolved_at IS NOT NULL AND resolved_at < ${rollupCutoff}::timestamp`
  )
  return { checks, hours, incidents }
}
