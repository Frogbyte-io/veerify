/**
 * @openapi
 * /api/newsletter/confirm/{token}:
 *   post:
 *     tags: [Public]
 *     summary: Confirm a newsletter subscription
 *     description: >
 *       Confirms every pending subscription the link covers and records the confirmation in the consent history
 *       (time, keyed hash of the IP, user agent, and the wording the person was shown). Responds with an HTML page.
 *     operationId: confirmNewsletterSubscription
 *     security: []
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Confirmed (text/html) }
 *       404: { description: "Unknown, used or expired link (text/html)" }
 *       429: { description: Too many requests }
 */
import { getClientIp } from '~/server/utils/client-ip'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { escapeHtmlText } from '~/server/utils/marketing-notice-page'
import { confirmSubscriptions } from '~/server/services/newsletter/preferences'
import { invalidLinkPage, namesHtml, sendPage } from '~/server/services/newsletter/pages'
import { NEWSLETTER_LINK_LIMIT } from '~/server/services/newsletter/limits'

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, NEWSLETTER_LINK_LIMIT)
  const confirmed = await confirmSubscriptions(getRouterParam(event, 'token') ?? '', {
    clientIp: getClientIp(event) ?? null,
    userAgent: getRequestHeader(event, 'user-agent') ?? null,
  })
  if (!confirmed) return invalidLinkPage(event)

  return sendPage(event, {
    title: 'You are subscribed',
    body: `<p>Thanks! You will receive ${namesHtml(confirmed.lists)} from <strong>${escapeHtmlText(confirmed.projectName)}</strong>.</p>
<p>Every email has a link to unsubscribe.</p>`,
  })
})
