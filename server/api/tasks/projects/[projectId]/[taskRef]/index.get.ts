/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}:
 *   get:
 *     tags: [Tasks]
 *     summary: Get a task
 *     description: >
 *       One task by id or key (`VEER-31`, any case). Project tasks: any project member, with the Tasks tool on. With
 *       `projectId` = `personal`: the caller's own personal task (`ME-n`) only; project membership and the Tasks
 *       setting do not apply. Every task response carries `needs` and `unlocks` (linked tasks you can open: id, key,
 *       title, status, readiness), `needsHidden`, the computed `readiness` (ready, blocked or null) and `waiting` (reason,
 *       until, since; null unless the status is waiting). `summary` (text, generatedAt) is an AI summary of a long
 *       description, written in the background with the workspace's AI key; null without one or while out of date. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer
 *       vfy_usr_...`).
 *     operationId: getTask
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *     responses:
 *       200: { description: The task }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project or task not found }
 */
import { createLogger } from '~/server/utils/logger'
import { safeErrorFields } from '~/server/utils/safe-error'
import { requestFreshRead } from '~/server/services/github/outbox'
import { kickSyncOps } from '~/server/services/github/sync-kick'
import { getTask } from '~/server/services/tasks/tasks'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTaskSpace } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, space } = await requireTaskSpace(event)
  const task = await getTask(space, getRouterParam(event, 'taskRef') ?? '', session.user.id)
  if (!task) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  // A linked issue is read again when its task is opened (at most once a minute); the page hears about any change.
  if (task.github?.syncState === 'syncing') {
    try {
      if (await requestFreshRead(task.id)) kickSyncOps()
    } catch (error) {
      // Best effort: the reconcile reads it anyway. Logged by name and code only.
      createLogger('github').warn('GitHub read on task open failed', safeErrorFields(error))
    }
  }
  return createSuccessResponse(task)
})
