/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/restore:
 *   post:
 *     tags: [Tasks]
 *     summary: Restore a deleted task
 *     description: >
 *       Brings back a task of this project (or of the caller's personal tasks) that was deleted in the last 24 hours,
 *       with its key, status and position; the Undo of a delete. A linked GitHub issue the delete closed is pushed
 *       again in the background (reopened when the task is open). `taskRef` is the task id: a deleted task's key no
 *       longer resolves. Same permission as deleting: project tasks, any project member with the Tasks tool on; with
 *       `projectId` = `personal`, the caller's own personal task only. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: restoreTask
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
 *         schema: { type: string, description: "The deleted task's id" }
 *     responses:
 *       200: { description: The restored task }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project not found, or no task of this space deleted in the last 24 hours with this id" }
 */
import { restoreTask } from '~/server/services/tasks/tasks'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTaskSpace } from '~/server/utils/task-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const { session, space } = await requireTaskSpace(event)
  const task = await restoreTask(space, getRouterParam(event, 'taskRef') ?? '', session.user.id)
  await publishTasksChanged(space)
  return createSuccessResponse(task)
})
