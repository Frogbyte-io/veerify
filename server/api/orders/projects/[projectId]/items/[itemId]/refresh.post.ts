/**
 * @openapi
 * /api/orders/projects/{projectId}/items/{itemId}/refresh:
 *   post:
 *     tags: [Orders]
 *     summary: Check an order item's price again
 *     description: >
 *       Reads the item's link again for a fresh price and picture (up to 6 seconds). Keeps the old values when the
 *       page has none. Any project member; the Orders tool must be on; 20 per minute per user. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: refreshOrderItem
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
 *     responses:
 *       200: { description: "`{ item }`" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Orders is off }
 *       404: { description: Project or item not found }
 *       429: { description: Too many requests }
 */
import { ordersNotFound, requireOrdersProject } from '~/server/utils/orders-access'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { refreshOrderItemDetails } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireOrdersProject(event)
  await requireRateLimit(event, {
    maxRequests: 20,
    windowSeconds: 60,
    identifier: 'orders-refresh',
    subject: session.user.id,
  })
  const item = await refreshOrderItemDetails(project.id, getRouterParam(event, 'itemId') ?? '')
  if (!item) ordersNotFound('Item not found')
  return createSuccessResponse({ item })
})
