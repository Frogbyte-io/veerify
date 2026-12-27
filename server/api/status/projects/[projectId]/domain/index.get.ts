/**
 * @openapi
 * /api/status/projects/{projectId}/domain:
 *   get:
 *     tags: [Status]
 *     summary: Get the status page domain
 *     description: >
 *       The domain of its own that opens this project's public status page (for example `status.example.com`), or
 *       `null`. Only `status: active` serves the page; `dns_required` and `ownership_verification_required` wait for
 *       `dnsRecords`. Any project member; the Status tool must be on. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getStatusPageDomain
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ hostname, status, dnsRecords: [{ type, name, value }], resolvedTo, message, lastCheckedAt }` or null" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Status is off" }
 *       404: { description: "Project not found" }
 */
import { getStatusDomain, serializeStatusDomain } from '~/server/services/domains/status-domain'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event)
  return createSuccessResponse(serializeStatusDomain(await getStatusDomain(project.id)))
})
