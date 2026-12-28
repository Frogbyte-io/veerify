/**
 * @openapi
 * /api/public/marketing-reports/{token}:
 *   get:
 *     tags: [Public]
 *     summary: The report behind a share link
 *     description: >
 *       The last 30 days of a project: figures with the change since the 30 days before, competitors, weekly AI visibility,
 *       recommended actions, new mentions and new site issues. Never has keys, email addresses or anything that changes data.
 *     security: []
 *     operationId: getSharedMarketingReport
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Report }
 *       404: { description: "Not a link, or it is revoked or expired" }
 *       429: { description: Too many requests }
 */
import { reportNotFound, requireParam } from '~/server/services/marketing/reports/access'
import { loadSharedReport } from '~/server/services/marketing/reports/content'
import { findSharedSite } from '~/server/services/marketing/reports/store'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, { maxRequests: 30, windowSeconds: 60, identifier: 'shared-marketing-report' })
  setHeader(event, 'cache-control', 'no-store')
  setHeader(event, 'x-robots-tag', 'noindex')
  const now = new Date()
  const shared = await findSharedSite(requireParam(event, 'token'), now)
  if (!shared) reportNotFound('This link has expired or was revoked')
  const { isEmpty: _isEmpty, ...report } = await loadSharedReport({ id: shared.siteId }, now)
  return createSuccessResponse({
    productName: shared.productName,
    site: new URL(shared.origin).hostname,
    expiresAt: shared.expiresAt,
    ...report,
  })
})
