/**
 * @openapi
 * /api/newsletter/u/{token}:
 *   get:
 *     tags: [Public]
 *     summary: Newsletter preferences page
 *     description: >
 *       Opened from the unsubscribe link in a newsletter. Lists the person's lists in that project with a button
 *       per list and one for all lists, each POSTing to this URL. Nothing changes on GET.
 *     operationId: getNewsletterPreferencesPage
 *     security: []
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Preferences page (text/html) }
 *       404: { description: "Invalid link, or the subscriber was deleted (text/html)" }
 *       429: { description: Too many requests }
 */
import { requireRateLimit } from '~/server/utils/rate-limit'
import { loadPreferences } from '~/server/services/newsletter/preferences'
import { invalidLinkPage, preferencesBody, sendPage } from '~/server/services/newsletter/pages'
import { NEWSLETTER_LINK_LIMIT } from '~/server/services/newsletter/limits'

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, NEWSLETTER_LINK_LIMIT)
  const view = await loadPreferences(getRouterParam(event, 'token') ?? '')
  if (!view) return invalidLinkPage(event)
  return sendPage(event, { title: 'Email preferences', body: preferencesBody(view) })
})
