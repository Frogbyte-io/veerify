/**
 * @openapi
 * /api/status/projects/{projectId}/domain:
 *   put:
 *     tags: [Status]
 *     summary: Connect a status page domain
 *     description: >
 *       Connects a subdomain that opens the public status page at its root, replacing the current one. It must differ
 *       from the project's own custom domain. Create the returned `dnsRecords`, then call
 *       `POST /api/status/projects/{projectId}/domain/verify`. Once `active` it is the page's canonical address; the
 *       page also stays on the project's public site. Project admins only; the Status tool must be on. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: connectStatusPageDomain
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
 *             required: [hostname]
 *             properties:
 *               hostname: { type: string, minLength: 1, maxLength: 253 }
 *     responses:
 *       200: { description: "`{ hostname, status, dnsRecords: [{ type, name, value }], resolvedTo, message, lastCheckedAt }`" }
 *       400: { description: "Not a valid subdomain" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, or Status is off" }
 *       404: { description: "Project not found" }
 *       409: { description: "The domain is in use by another project or as the custom domain of this one" }
 */
import { z } from 'zod'
import { connectStatusDomain, serializeStatusDomain } from '~/server/services/domains/status-domain'
import { clearPublicSnapshotCache } from '~/server/services/public-site/snapshot'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'
import { validateBody } from '~/server/utils/validation'

const schema = z.object({ hostname: z.string().trim().min(1, 'Enter a domain').max(253, 'Domain too long') })

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event, { admin: true })
  const { hostname } = await validateBody(event, schema)
  const row = await connectStatusDomain(project.id, hostname)
  clearPublicSnapshotCache()
  return createSuccessResponse(serializeStatusDomain(row))
})
