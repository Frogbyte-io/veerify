/**
 * @openapi
 * /api/orders/shipments/{shipmentId}:
 *   patch:
 *     tags: [Orders]
 *     summary: Change a parcel or mark it delivered
 *     description: >
 *       Changes the fields sent. Another carrier starts its tracking again; `itemIds: null` means all of the order's items.
 *       Items whose every parcel is delivered become received.
 *     operationId: updateOrderShipment
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { in: path, name: shipmentId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               carrier: { type: string, nullable: true, enum: [bring, postnord, helthjem, dhl, ups, fedex, gls, cainiao, yunexpress, 4px, chinapost] }
 *               itemIds: { type: array, nullable: true, items: { type: string } }
 *               delivered: { type: boolean, enum: [true], description: You have it; stops live tracking }
 *     responses:
 *       200: { description: "`{ shipment }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       404: { description: Not found, or no access to any project of the order }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { requireShipment, shipmentUpdateSchema, toShipment, updateShipment } from '~/server/services/orders/shipments'
import { kickOrderTracking } from '~/server/services/orders/tracking'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, shipmentUpdateSchema)
  const { shipment, items } = await requireShipment(getRouterParam(event, 'shipmentId') ?? '', session.user.id)
  const updated = await updateShipment(shipment, body)
  if (updated.trackingState === 'new') kickOrderTracking()
  return createSuccessResponse({ shipment: toShipment(updated, new Set(items.map((item) => item.id))) })
})
