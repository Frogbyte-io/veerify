/**
 * @openapi
 * /api/status/projects/{projectId}/domain/verify:
 *   post:
 *     tags: [Status]
 *     summary: Check the status page domain
 *     description: >
 *       Checks DNS and the provider's state of the status page domain now and stores the result. With Cloudflare for
 *       SaaS the state is also refreshed in the background. Project admins only; the Status tool must be on. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: verifyStatusPageDomain
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ hostname, status, dnsRecords: [{ type, name, value }], resolvedTo, message, lastCheckedAt }`" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, or Status is off" }
 *       404: { description: "Project not found, or it has no status page domain" }
 *       409: { description: "The domain was changed or removed meanwhile" }
 */
import { serializeStatusDomain, verifyStatusDomain } from '~/server/services/domains/status-domain'
import { clearPublicSnapshotCache } from '~/server/services/public-site/snapshot'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event, { admin: true })
  const row = await verifyStatusDomain(project.id)
  clearPublicSnapshotCache()
  return createSuccessResponse(serializeStatusDomain(row))
})
