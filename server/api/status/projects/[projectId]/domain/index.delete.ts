/**
 * @openapi
 * /api/status/projects/{projectId}/domain:
 *   delete:
 *     tags: [Status]
 *     summary: Remove the status page domain
 *     description: >
 *       Disconnects the status page's own domain. The page stays on the project's public site. Does nothing when there
 *       is none. Project admins only; the Status tool must be on. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: removeStatusPageDomain
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`null`: the project has no status page domain any more" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, or Status is off" }
 *       404: { description: "Project not found" }
 */
import { removeStatusDomain } from '~/server/services/domains/status-domain'
import { clearPublicSnapshotCache } from '~/server/services/public-site/snapshot'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event, { admin: true })
  await removeStatusDomain(project.id)
  clearPublicSnapshotCache()
  return createSuccessResponse(null)
})
