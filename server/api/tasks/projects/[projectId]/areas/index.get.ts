/**
 * @openapi
 * /api/tasks/projects/{projectId}/areas:
 *   get:
 *     tags: [Tasks]
 *     summary: List task areas
 *     description: >
 *       The project's areas (Hardware, Firmware, Software…) in lane order, each with how many epics chose it and how
 *       many live tasks it covers (their own area, else their epic's, else the epic's parent's). Any project member;
 *       the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskAreas
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Array of areas. Area: id, projectId, name, color (orange, teal, violet, green, slate, pink, olive, blue, red, amber), position, epicCount, taskCount, createdAt, updatedAt" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 */
import { listAreas } from '~/server/services/tasks/areas'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  return createSuccessResponse(await listAreas(project.id))
})
