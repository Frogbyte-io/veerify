/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}:
 *   get:
 *     tags: [Tasks]
 *     summary: Get an epic
 *     description: >
 *       One epic by id or key (VEER-E12, any case), with task counts per status. Its tasks: list tasks with
 *       `epic=<id>`; its comments and activity: `…/comments`, `…/activity`. Any project member; the Tasks tool must be on. Requires authentication: a session cookie or
 *       a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskEpic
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
 *       200: { description: "Epic: id, projectId, number, key (VEER-E12), title, description, status, targetDate, createdByUserId, createdAt, updatedAt, counts (tasks per status), total, areaId, area (effective: own or the parent's), parentEpicId, parent (id, key, title), children (id, key, title, status, done, total), leadUserId, lead (id, name, image), summary (text, generatedAt: AI summary of a long description, or null)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or epic not found" }
 */
import { getEpic } from '~/server/services/tasks/epics'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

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
  return createSuccessResponse(epic)
})
