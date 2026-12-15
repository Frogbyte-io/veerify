/**
 * @openapi
 * /api/orders/payers:
 *   get:
 *     tags: [Orders]
 *     summary: List the workspace's order payers
 *     description: >
 *       Every payer (the company that pays) of the active workspace, for order items of any of its projects. Any workspace member. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listOrderPayers
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "`{ payers }`" }
 *       401: { description: Not authenticated }
 */
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { listWorkspacePayers } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { organizationId } = await requireAuthWithOrganization(event)
  return createSuccessResponse({ payers: await listWorkspacePayers(organizationId) })
})
