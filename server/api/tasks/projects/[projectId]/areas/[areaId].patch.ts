/**
 * @openapi
 * /api/tasks/projects/{projectId}/areas/{areaId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Change a task area
 *     description: >
 *       Renames, recolours or moves an area (`position`: lanes and groups are ordered by it, lowest first), or says
 *       whether agents may be handed its tasks (`agents`: Start in a task's Agent section). Epics and tasks keep it. Project admins only; the Tasks tool must be on. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskArea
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             minProperties: 1
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 40 }
 *               color: { type: string, enum: [orange, teal, violet, green, slate, pink, olive, blue, red, amber] }
 *               position: { type: number }
 *               agents: { type: boolean, description: "Agents may be handed tasks of this area" }
 *     responses:
 *       200: { description: "The area" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, no access to this project, or Tasks is off" }
 *       404: { description: "Project or area not found" }
 *       409: { description: "AREA_NAME_TAKEN: another area has this name" }
 */
import { updateArea } from '~/server/services/tasks/areas'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { updateTaskAreaSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event, { admin: true })
  const body = await validateBody(event, updateTaskAreaSchema)
  const area = await updateArea(project.id, getRouterParam(event, 'areaId') ?? '', body)
  await publishTasksChanged(project.id)
  return createSuccessResponse(area)
})
