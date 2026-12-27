/**
 * @openapi
 * /api/orders/items/{itemId}/shipments:
 *   post:
 *     tags: [Orders]
 *     summary: Add a parcel to the order of an item
 *     description: >
 *       Adds a tracking number to the order this (ordered or received) item was bought in. `tracking` is a number or
 *       the address of a carrier's tracking page; the carrier is detected when it is not given. `itemIds` names the
 *       order's items in this parcel (default: all of them). When every parcel of an item is delivered, the item
 *       becomes received by itself.
 *     operationId: addOrderShipment
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { in: path, name: itemId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [tracking]
 *             properties:
 *               tracking: { type: string }
 *               carrier: { type: string, nullable: true, enum: [bring, postnord, helthjem, dhl, ups, fedex, gls, cainiao, yunexpress, 4px, chinapost] }
 *               itemIds: { type: array, nullable: true, items: { type: string } }
 *     responses:
 *       200: { description: "`{ orderId, shipment }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       404: { description: Not found, or no access to any project of the order }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import {
  addShipment,
  requirePurchaseOfItem,
  shipmentCreateSchema,
  toShipment,
} from '~/server/services/orders/shipments'
import { kickOrderTracking } from '~/server/services/orders/tracking'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, shipmentCreateSchema)
  const { orderId } = await requirePurchaseOfItem(getRouterParam(event, 'itemId') ?? '', session.user.id)
  const shipment = await addShipment(orderId, session.user.id, body)
  kickOrderTracking()
  return createSuccessResponse({ orderId, shipment: toShipment(shipment) })
})
