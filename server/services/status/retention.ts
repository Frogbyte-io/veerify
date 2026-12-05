import { and, isNotNull, lt } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusCheck, statusCheckHourly, statusIncident } from '~/server/database/schema/status'

/** Raw checks are kept 7 days; hourly rollups and resolved incidents 90 days. Open incidents are never pruned. */
export const RAW_CHECK_RETENTION_DAYS = 7
export const ROLLUP_RETENTION_DAYS = 90

const DAY_MS = 86_400_000

export async function pruneStatusHistory(now = new Date()) {
  const rawCutoff = new Date(now.getTime() - RAW_CHECK_RETENTION_DAYS * DAY_MS)
  const rollupCutoff = new Date(now.getTime() - ROLLUP_RETENTION_DAYS * DAY_MS)
  const checks = await db
    .delete(statusCheck)
    .where(lt(statusCheck.checkedAt, rawCutoff))
    .returning({ id: statusCheck.id })
  const hours = await db
    .delete(statusCheckHourly)
    .where(lt(statusCheckHourly.hour, rollupCutoff))
    .returning({ hour: statusCheckHourly.hour })
  const incidents = await db
    .delete(statusIncident)
    .where(and(isNotNull(statusIncident.resolvedAt), lt(statusIncident.resolvedAt, rollupCutoff)))
    .returning({ id: statusIncident.id })
  return { checks: checks.length, hours: hours.length, incidents: incidents.length }
}
