/**
 * @openapi
 * /api/status/projects/{projectId}/incidents:
 *   get:
 *     tags: [Status]
 *     summary: List recent status incidents
 *     description: >
 *       The 50 latest incidents across the project's monitors, newest first, open ones included. Any project
 *       member; the Status tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listStatusIncidents
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Incidents }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Status is off }
 *       404: { description: Project not found }
 */
import { listProjectIncidents } from '~/server/services/status/queries'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event)
  return createSuccessResponse(await listProjectIncidents(project.id))
})
