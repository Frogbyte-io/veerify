import { runStatusChecks } from '~/server/services/status/runner'
import { defineScheduledTask } from '../registry'

/** Status tool: checks due monitors, opens and resolves incidents, sends alerts and reminders. */
export const STATUS_CHECKS_TASK_NAME = 'status:checks'

export const statusChecksTask = defineScheduledTask(STATUS_CHECKS_TASK_NAME, '* * * * *', () => runStatusChecks())
