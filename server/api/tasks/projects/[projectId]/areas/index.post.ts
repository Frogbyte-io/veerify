/**
 * @openapi
 * /api/tasks/projects/{projectId}/areas:
 *   post:
 *     tags: [Tasks]
 *     summary: Create a task area
 *     description: >
 *       Adds an area at the end of the lanes. Names are unique in the project ignoring case; up to 30 areas. Without
 *       a colour the first one not used yet. Project admins only; the Tasks tool must be on. Requires authentication:
 *       a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskArea
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 40 }
 *               color: { type: string, enum: [orange, teal, violet, green, slate, pink, olive, blue, red, amber] }
 *               agents:
 *                 type: boolean
 *                 description: >
 *                   Agents may be handed tasks of this area (Start in a task's Agent section). Default: off for
 *                   Hardware, Mechanical and Ops, on for any other name.
 *     responses:
 *       201: { description: "The area. Area: id, projectId, name, color, position, agents, epicCount, taskCount, createdAt, updatedAt" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, no access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 *       409: { description: "AREA_NAME_TAKEN: another area has this name; AREA_LIMIT: the project has 30 areas" }
 */
import { createArea } from '~/server/services/tasks/areas'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { createTaskAreaSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const body = await validateBody(event, createTaskAreaSchema)
  const area = await createArea(project.id, session.user.id, body)
  await publishTasksChanged(project.id)
  setResponseStatus(event, 201)
  return createSuccessResponse(area)
})
