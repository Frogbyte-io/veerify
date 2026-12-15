/**
 * @openapi
 * /api/orders/projects/{projectId}/items/{itemId}:
 *   patch:
 *     tags: [Orders]
 *     summary: Change an order item
 *     description: >
 *       Changes the fields sent (same fields as creating one, except `fetchDetails`). Use
 *       `POST /api/orders/items/bulk` to start ordering, mark ordered or received. Any project member; the Orders tool
 *       must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateOrderItem
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               url: { type: string, nullable: true }
 *               name: { type: string }
 *               quantity: { type: integer, minimum: 1 }
 *               needed: { type: boolean }
 *               unitPriceMinor: { type: integer, nullable: true }
 *               currency: { type: string }
 *               note: { type: string }
 *               forLabel: { type: string, nullable: true }
 *               addressId: { type: string, nullable: true }
 *               payerId: { type: string, nullable: true }
 *               requestedByUserId: { type: string, nullable: true }
 *               imageUrl: { type: string, nullable: true }
 *     responses:
 *       200: { description: "`{ item }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Orders is off }
 *       404: { description: Project or item not found }
 */
import { ordersNotFound, requireOrdersProject } from '~/server/utils/orders-access'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { orderItemInputSchema, updateOrderItem } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { project } = await requireOrdersProject(event)
  const body = await validateBody(event, orderItemInputSchema)
  const item = await updateOrderItem(project, getRouterParam(event, 'itemId') ?? '', body)
  if (!item) ordersNotFound('Item not found')
  return createSuccessResponse({ item })
})
