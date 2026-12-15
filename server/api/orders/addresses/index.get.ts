/**
 * @openapi
 * /api/orders/addresses:
 *   get:
 *     tags: [Orders]
 *     summary: List the workspace's order addresses
 *     description: >
 *       Every delivery address of the active workspace, for order items of any of its projects. Any workspace member. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listOrderAddresses
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "`{ addresses }`" }
 *       401: { description: Not authenticated }
 */
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { listWorkspaceAddresses } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { organizationId } = await requireAuthWithOrganization(event)
  return createSuccessResponse({ addresses: await listWorkspaceAddresses(organizationId) })
})
