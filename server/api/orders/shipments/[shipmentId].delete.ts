/**
 * @openapi
 * /api/orders/shipments/{shipmentId}:
 *   delete:
 *     tags: [Orders]
 *     summary: Remove a parcel from its order
 *     description: >
 *       Items keep their status.
 *     operationId: deleteOrderShipment
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { in: path, name: shipmentId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "`{ deleted: true }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       404: { description: Not found, or no access to any project of the order }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { deleteShipment, requireShipment } from '~/server/services/orders/shipments'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { shipment } = await requireShipment(getRouterParam(event, 'shipmentId') ?? '', session.user.id)
  await deleteShipment(shipment.id)
  return createSuccessResponse({ deleted: true })
})
