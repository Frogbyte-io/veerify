/**
 * @openapi
 * /api/orders/addresses/{addressId}:
 *   patch:
 *     tags: [Orders]
 *     summary: Change an order address
 *     description: >
 *       Renames or edits a delivery address of the active workspace. Any workspace member. Requires authentication: a session
 *       cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateOrderAddress
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: addressId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               label: { type: string, example: "Office, Oslo" }
 *               details: { type: string, description: "The full address, one line per line" }
 *     responses:
 *       200: { description: "`{ address }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       404: { description: Not found in this workspace }
 */
import { ordersNotFound } from '~/server/utils/orders-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { updateAddress, orderAddressSchema } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { organizationId } = await requireAuthWithOrganization(event)
  const body = await validateBody(event, orderAddressSchema.partial())
  const row = await updateAddress(organizationId, getRouterParam(event, 'addressId') ?? '', body)
  if (!row) ordersNotFound('Address not found')
  return createSuccessResponse({ address: row })
})
