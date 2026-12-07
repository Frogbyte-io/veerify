/**
 * @openapi
 * /api/cron/tasks-due-reminders:
 *   get:
 *     tags: [Internal]
 *     summary: Send due-date and custom reminders for tasks
 *     operationId: cronTasksDueReminders
 *     responses:
 *       200: { description: Due-date reminder pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { TASK_DUE_REMINDERS_TASK_NAME } from '~/server/services/scheduler/tasks/task-due-reminders'

export default createCronHttpHandler(TASK_DUE_REMINDERS_TASK_NAME)
