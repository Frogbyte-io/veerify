/**
 * @openapi
 * /api/orders/purchases/{orderId}:
 *   patch:
 *     tags: [Orders]
 *     summary: Change an order's number
 *     description: >
 *       The store's order number, which also matches shipping emails to the order. Changes every item of the order.
 *     operationId: updateOrderPurchase
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderNumber]
 *             properties:
 *               orderNumber: { type: string, nullable: true, maxLength: 120 }
 *     responses:
 *       200: { description: "`{ orderId, orderNumber }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       404: { description: Not found, or no access to any project of the order }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { purchaseUpdateSchema, requirePurchase, setPurchaseNumber } from '~/server/services/orders/shipments'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { orderNumber } = await validateBody(event, purchaseUpdateSchema)
  const orderId = getRouterParam(event, 'orderId') ?? ''
  await requirePurchase(orderId, session.user.id)
  await setPurchaseNumber(orderId, orderNumber)
  return createSuccessResponse({ orderId, orderNumber: orderNumber || null })
})
