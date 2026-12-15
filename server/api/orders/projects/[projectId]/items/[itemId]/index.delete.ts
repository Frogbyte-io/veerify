/**
 * @openapi
 * /api/orders/projects/{projectId}/items/{itemId}:
 *   delete:
 *     tags: [Orders]
 *     summary: Delete an order item
 *     description: >
 *       Removes the item from the list. Any project member; the Orders tool must be on. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteOrderItem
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
 *       200: { description: "`{ deleted: true }`" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Orders is off }
 *       404: { description: Project or item not found }
 */
import { ordersNotFound, requireOrdersProject } from '~/server/utils/orders-access'
import { createSuccessResponse } from '~/server/utils/response'
import { deleteOrderItem } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { project } = await requireOrdersProject(event)
  if (!(await deleteOrderItem(project.id, getRouterParam(event, 'itemId') ?? ''))) ordersNotFound('Item not found')
  return createSuccessResponse({ deleted: true })
})
