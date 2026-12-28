/**
 * @openapi
 * /api/marketing/reports/unsubscribe/{token}:
 *   get:
 *     tags: [Public]
 *     summary: Unsubscribe page of a marketing report
 *     description: >
 *       Shows an HTML page with a button that POSTs to this URL. GET changes nothing, so mail scanners cannot unsubscribe anyone.
 *     security: []
 *     operationId: getMarketingReportUnsubscribePage
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Confirmation page (text/html) }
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
  if (!target.productName) {
    return sendPage(event, { title: 'You are not on the list', body: '<p>You do not get this report any more.</p>' })
  }
  return sendPage(event, {
    title: 'Unsubscribe',
    body: `<p>Stop getting marketing reports about <strong>${escapeHtmlText(target.productName)}</strong>?</p>
<form method="post"><button type="submit">Unsubscribe</button></form>`,
  })
})
