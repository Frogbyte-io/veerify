/**
 * @openapi
 * /api/orders/projects/{projectId}/items:
 *   post:
 *     tags: [Orders]
 *     summary: Add an order item
 *     description: >
 *       Adds something to buy to the project's order list. A `url` alone is enough: the store is read from its host,
 *       and the name, picture and price from the page (up to 6 seconds; `fetchDetails: false` skips it). Without a
 *       link, give a `name`. The delivery address and payer default to the project's defaults, and the requester to
 *       the caller. `unitPriceMinor` is the price of one in minor units (øre, cents). Any project member; the Orders
 *       tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createOrderItem
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               url: { type: string, description: "Product page" }
 *               name: { type: string }
 *               quantity: { type: integer, minimum: 1 }
 *               needed: { type: boolean, description: "Needed now (true) or when we order from there anyway (false, default)" }
 *               unitPriceMinor: { type: integer, nullable: true }
 *               currency: { type: string, example: NOK }
 *               note: { type: string }
 *               forLabel: { type: string, description: "What it is for: a task or epic key, or a product name" }
 *               addressId: { type: string, nullable: true }
 *               payerId: { type: string, nullable: true }
 *               requestedByUserId: { type: string, nullable: true }
 *               imageUrl: { type: string, nullable: true }
 *               fetchDetails: { type: boolean, default: true }
 *     responses:
 *       201: { description: "`{ item }`" }
 *       400: { description: Invalid input }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Orders is off }
 *       404: { description: Project not found }
 *       429: { description: Too many page reads; shares the link preview limit of 30 per minute }
 */
import { requireOrdersProject } from '~/server/utils/orders-access'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { createOrderItem, orderItemCreateSchema } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireOrdersProject(event)
  const body = await validateBody(event, orderItemCreateSchema)
  if (body.url && body.fetchDetails !== false) {
    // Reading the page is the same outbound fetch as the link preview: share its limit
    await requireRateLimit(event, {
      maxRequests: 30,
      windowSeconds: 60,
      identifier: 'orders-link-preview',
      subject: session.user.id,
    })
  }
  const item = await createOrderItem(project, session.user.id, body)
  setResponseStatus(event, 201)
  return createSuccessResponse({ item })
})
