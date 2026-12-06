/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete an epic
 *     description: >
 *       Deletes the epic. Its tasks stay, without an epic. Any project member; the Tasks tool must be on.
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskEpic
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: epicRef
 *         required: true
 *         schema: { type: string, description: "Epic id or key, e.g. VEER-E12" }
 *     responses:
 *       200: { description: "Deleted" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or epic not found" }
 */
import { deleteEpic, getEpic } from '~/server/services/tasks/epics'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const epic = await getEpic(project.id, getRouterParam(event, 'epicRef') ?? '')
  if (!epic) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Epic not found'),
    })
  }
  await deleteEpic(project.id, epic.id)
  await publishTasksChanged(project.id)
  return createSuccessResponse({ id: epic.id })
})
