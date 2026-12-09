/**
 * @openapi
 * /api/cron/tasks-github-sync:
 *   get:
 *     tags: [Internal]
 *     summary: Send due GitHub sync ops
 *     operationId: cronTasksGithubSync
 *     responses:
 *       200: { description: Sync pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { GITHUB_SYNC_TASK_NAME } from '~/server/services/scheduler/tasks/github-sync'

export default createCronHttpHandler(GITHUB_SYNC_TASK_NAME)
