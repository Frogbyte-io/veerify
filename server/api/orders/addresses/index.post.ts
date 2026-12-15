/**
 * @openapi
 * /api/orders/addresses:
 *   post:
 *     tags: [Orders]
 *     summary: Add an order address
 *     description: >
 *       Adds a delivery address to the active workspace. Any workspace member. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createOrderAddress
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [label]
 *             properties:
 *               label: { type: string, example: "Office, Oslo" }
 *               details: { type: string, description: "The full address, one line per line" }
 *     responses:
 *       201: { description: "`{ address }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 */
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { createAddress, orderAddressSchema } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const body = await validateBody(event, orderAddressSchema)
  setResponseStatus(event, 201)
  return createSuccessResponse({ address: await createAddress(organizationId, session.user.id, body) })
})
