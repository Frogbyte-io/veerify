/**
 * @openapi
 * /api/orders/link-preview:
 *   post:
 *     tags: [Orders]
 *     summary: Read a product link
 *     description: >
 *       What quick add shows before an item is added: the store from the link's host, and the name, picture and price
 *       of one (minor units) from the page, up to 6 seconds. `fetched: false` means the page could not be read and the
 *       fields come from the link only. Only public addresses are fetched. 30 per minute per user. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: previewOrderLink
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [url]
 *             properties:
 *               url: { type: string }
 *     responses:
 *       200: { description: "`{ url, storeKey, storeName, name, imageUrl, unitPriceMinor, currency, fetched }`" }
 *       400: { description: Not a link }
 *       401: { description: Not authenticated }
 *       429: { description: Too many requests }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { ordersInvalid } from '~/server/utils/orders-access'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { fetchProductPreview } from '~/server/services/orders/link-preview'
import { normaliseOrderUrl, ORDER_URL_MAX, storeName } from '~/lib/orders'

const schema = z.object({ url: z.string().trim().min(1).max(ORDER_URL_MAX) })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, schema)
  if (!normaliseOrderUrl(body.url)) ordersInvalid('Not a link')
  await requireRateLimit(event, {
    maxRequests: 30,
    windowSeconds: 60,
    identifier: 'orders-link-preview',
    subject: session.user.id,
  })
  const preview = await fetchProductPreview(body.url)
  return createSuccessResponse({ ...preview, storeName: storeName(preview.storeKey) })
})
