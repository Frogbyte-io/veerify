/**
 * @openapi
 * /api/marketing/reports/unsubscribe/{token}:
 *   post:
 *     tags: [Public]
 *     summary: Unsubscribe from a marketing report
 *     description: >
 *       Also the RFC 8058 one-click target (`List-Unsubscribe-Post`). An address outside the project is added to the
 *       workspace's suppression list too, like an unsubscribe from review requests. Responds with an HTML page.
 *     security: []
 *     operationId: submitMarketingReportUnsubscribe
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Unsubscribed (text/html) }
 *       404: { description: Link not found }
 */
import { reportNotFound, requireParam } from '~/server/services/marketing/reports/access'
import { findUnsubscribeTarget } from '~/server/services/marketing/reports/store'
import { sendPage } from '~/server/services/newsletter/pages'
import { escapeHtmlText } from '~/server/utils/marketing-notice-page'
import { rateLimits, requireRateLimit } from '~/server/utils/rate-limit'

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, { ...rateLimits.relaxed, identifier: 'marketing-report-unsubscribe' })
  const target = await findUnsubscribeTarget(requireParam(event, 'token'))
  if (!target) reportNotFound('This link is not valid')
  await target.unsubscribe()
  const about = target.productName ? ` about <strong>${escapeHtmlText(target.productName)}</strong>` : ''
  return sendPage(event, {
    title: 'You are unsubscribed',
    body: `<p>You will not get more marketing reports${about}.</p>`,
  })
})
