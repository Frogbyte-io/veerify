/**
 * @openapi
 * /api/tasks/projects/{projectId}/areas/{areaId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a task area
 *     description: >
 *       Deletes an area. Epics and tasks that chose it lose it; tasks then take their epic's area again. Saved views
 *       filtering by it show nothing for that filter until it is changed. Project admins only; the Tasks tool must be
 *       on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskArea
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: areaId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Deleted. Data: epics and tasks (how many epics and live tasks had chosen it)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, no access to this project, or Tasks is off" }
 *       404: { description: "Project or area not found" }
 */
import { deleteArea } from '~/server/services/tasks/areas'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event, { admin: true })
  const result = await deleteArea(project.id, getRouterParam(event, 'areaId') ?? '')
  await publishTasksChanged(project.id)
  return createSuccessResponse(result)
})
