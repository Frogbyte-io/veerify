/**
 * @openapi
 * /api/cron/tasks-github-reconcile:
 *   get:
 *     tags: [Internal]
 *     summary: Reconcile tasks with their GitHub issues (missed webhooks)
 *     operationId: cronTasksGithubReconcile
 *     responses:
 *       200: { description: Reconcile pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { GITHUB_RECONCILE_TASK_NAME } from '~/server/services/scheduler/tasks/github-reconcile'

export default createCronHttpHandler(GITHUB_RECONCILE_TASK_NAME)
