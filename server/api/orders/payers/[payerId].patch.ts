/**
 * @openapi
 * /api/orders/payers/{payerId}:
 *   patch:
 *     tags: [Orders]
 *     summary: Change an order payer
 *     description: >
 *       Renames or edits a payer (the company that pays) of the active workspace. Any workspace member. Requires authentication: a session
 *       cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateOrderPayer
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: payerId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, example: "Frogbyte AS" }
 *     responses:
 *       200: { description: "`{ payer }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       404: { description: Not found in this workspace }
 */
import { ordersNotFound } from '~/server/utils/orders-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { updatePayer, orderPayerSchema } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { organizationId } = await requireAuthWithOrganization(event)
  const body = await validateBody(event, orderPayerSchema)
  const row = await updatePayer(organizationId, getRouterParam(event, 'payerId') ?? '', body)
  if (!row) ordersNotFound('Payer not found')
  return createSuccessResponse({ payer: row })
})
