/**
 * @openapi
 * /api/tasks/projects/{projectId}/areas/defaults:
 *   post:
 *     tags: [Tasks]
 *     summary: Add the default task areas
 *     description: >
 *       Adds the default areas the project does not have yet (by name, ignoring case): Hardware, Firmware, Software,
 *       Mechanical and Ops. Nothing is added on its own: areas exist only once someone adds them. Project admins
 *       only; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: addDefaultTaskAreas
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Every area of the project afterwards, in lane order" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, no access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 *       409: { description: "AREA_LIMIT: the defaults would take the project over 30 areas" }
 */
import { addDefaultAreas } from '~/server/services/tasks/areas'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const areas = await addDefaultAreas(project.id, session.user.id)
  await publishTasksChanged(project.id)
  return createSuccessResponse(areas)
})
