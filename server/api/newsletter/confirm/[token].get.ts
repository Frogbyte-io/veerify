/**
 * @openapi
 * /api/newsletter/confirm/{token}:
 *   get:
 *     tags: [Public]
 *     summary: Newsletter confirmation page
 *     description: >
 *       Opened from the double opt-in email. Shows the lists the link confirms and a button that POSTs to this
 *       URL. Nothing changes on GET, so mail scanners that prefetch links cannot confirm anyone.
 *     operationId: getNewsletterConfirmationPage
 *     security: []
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Confirmation page (text/html) }
 *       404: { description: "Unknown, used or expired link (text/html)" }
 *       429: { description: Too many requests }
 */
import { requireRateLimit } from '~/server/utils/rate-limit'
import { escapeHtmlText } from '~/server/utils/marketing-notice-page'
import { previewConfirmation } from '~/server/services/newsletter/preferences'
import { invalidLinkPage, namesHtml, sendPage } from '~/server/services/newsletter/pages'
import { NEWSLETTER_LINK_LIMIT } from '~/server/services/newsletter/limits'

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, NEWSLETTER_LINK_LIMIT)
  const preview = await previewConfirmation(getRouterParam(event, 'token') ?? '')
  if (!preview) return invalidLinkPage(event)

  return sendPage(event, {
    title: 'Confirm your subscription',
    body: `<p>Confirm that you want to receive ${namesHtml(preview.lists)} from <strong>${escapeHtmlText(preview.projectName)}</strong>.</p>
<form method="post"><button type="submit">Confirm subscription</button></form>`,
  })
})
