/**
 * @openapi
 * /api/orders/payers:
 *   post:
 *     tags: [Orders]
 *     summary: Add an order payer
 *     description: >
 *       Adds a payer (the company that pays) to the active workspace. Any workspace member. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createOrderPayer
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, example: "Frogbyte AS" }
 *     responses:
 *       201: { description: "`{ payer }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 */
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { createPayer, orderPayerSchema } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const body = await validateBody(event, orderPayerSchema)
  setResponseStatus(event, 201)
  return createSuccessResponse({ payer: await createPayer(organizationId, session.user.id, body) })
})
