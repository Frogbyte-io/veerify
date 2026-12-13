/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics:
 *   get:
 *     tags: [Tasks]
 *     summary: List epics
 *     description: >
 *       The project's epics by number, each with its live task counts per status for progress. Any project
 *       member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskEpics
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [open, closed] }
 *     responses:
 *       200: { description: "Array of epics. Epic: id, projectId, number, key (VEER-E12), title, description, status, targetDate, createdByUserId, createdAt, updatedAt, counts (tasks per status), total, areaId, area, parentEpicId, parent, children, leadUserId, lead (id, name, image), summary (AI summary of a long description, or null)" }
 *       400: { description: "Invalid query" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 */
import { listEpics } from '~/server/services/tasks/epics'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { listEpicsQuerySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const query = validateQuery(event, listEpicsQuerySchema)
  return createSuccessResponse(await listEpics(project.id, query))
})
