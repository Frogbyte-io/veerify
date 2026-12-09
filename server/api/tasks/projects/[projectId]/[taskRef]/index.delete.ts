/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a task
 *     description: >
 *       Soft-deletes the task: it disappears from lists and its key stops resolving; the number is not reused. A
 *       linked GitHub issue is closed (as not planned) in the background; the link is kept. The task can be brought
 *       back by id for 24 hours (`restoreTask`), which pushes it to its issue again.
 *       Project tasks: any project member, with the Tasks tool on. With `projectId` = `personal`: the caller's own
 *       personal task (`ME-n`) only; project membership and the Tasks setting do not apply. Requires authentication:
 *       a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTask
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
 *       200: { description: Task deleted }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project or task not found }
 */
import { getTask, softDeleteTask } from '~/server/services/tasks/tasks'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTaskSpace } from '~/server/utils/task-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const { session, space } = await requireTaskSpace(event)
  const task = await getTask(space, getRouterParam(event, 'taskRef') ?? '')
  if (!task) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  await softDeleteTask(space, task.id, session.user.id)
  await publishTasksChanged(space)
  return createSuccessResponse({ id: task.id })
})
