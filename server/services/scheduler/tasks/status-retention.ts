import { pruneStatusHistory } from '~/server/services/status/retention'
import { defineScheduledTask } from '../registry'

/** Status tool: prunes raw checks (7 days), hourly rollups and resolved incidents (90 days). */
export const STATUS_RETENTION_TASK_NAME = 'status:retention'

export const statusRetentionTask = defineScheduledTask(STATUS_RETENTION_TASK_NAME, '25 * * * *', () =>
  pruneStatusHistory()
)
