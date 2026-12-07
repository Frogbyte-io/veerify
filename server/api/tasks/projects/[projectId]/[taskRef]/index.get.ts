/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}:
 *   get:
 *     tags: [Tasks]
 *     summary: Get a task
 *     description: >
 *       One task by id or key (`VEER-31`, any case). Any project member; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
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
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project or task not found }
 */
import { getTask } from '~/server/services/tasks/tasks'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTaskSpace } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { space } = await requireTaskSpace(event)
  const task = await getTask(space, getRouterParam(event, 'taskRef') ?? '')
  if (!task) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  return createSuccessResponse(task)
})
