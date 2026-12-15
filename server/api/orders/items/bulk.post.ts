/**
 * @openapi
 * /api/orders/items/bulk:
 *   post:
 *     tags: [Orders]
 *     summary: Start ordering, mark ordered or received, or delete order items
 *     description: >
 *       Applies one action to up to 200 items, each checked against its own project (access and the Orders tool on).
 *       `claim` marks wanted items as being ordered by the caller (others see "X is ordering"), `unclaim` clears that,
 *       `ordered` records the caller, the time and an optional `orderNumber`, `received` marks them received, `wanted`
 *       puts them back on the list, `delete` removes them. Results are per item. Requires authentication: a session
 *       cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: bulkOrderItems
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids, action]
 *             properties:
 *               ids: { type: array, items: { type: string }, maxItems: 200 }
 *               action: { type: string, enum: [claim, unclaim, ordered, received, wanted, delete] }
 *               orderNumber: { type: string, nullable: true }
 *     responses:
 *       200: { description: "`{ results: [{ id, ok, error?, item? }] }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { applyOrderBulk, orderBulkSchema } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, orderBulkSchema)
  return createSuccessResponse({ results: await applyOrderBulk(session.user.id, body) })
})
