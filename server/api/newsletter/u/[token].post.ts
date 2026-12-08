/**
 * @openapi
 * /api/newsletter/u/{token}:
 *   post:
 *     tags: [Public]
 *     summary: Unsubscribe from newsletter lists
 *     description: >
 *       The preferences page posts `list=<listId>` or `list=all`. Also the RFC 8058 one-click target: a body of
 *       `List-Unsubscribe=One-Click` (form-urlencoded or multipart/form-data) leaves the list the email was sent
 *       for, or every list of the project when the link names none. A link for a list that no longer exists
 *       changes nothing. Pending subscriptions are withdrawn too. Recorded in the consent history. Responds with
 *       an HTML page.
 *     operationId: unsubscribeNewsletter
 *     security: []
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/x-www-form-urlencoded:
 *           schema:
 *             type: object
 *             properties:
 *               list: { type: string, description: A list id, or `all` }
 *               List-Unsubscribe: { type: string, enum: [One-Click] }
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               list: { type: string, description: A list id, or `all` }
 *               List-Unsubscribe: { type: string, enum: [One-Click] }
 *     responses:
 *       200: { description: Unsubscribed (text/html) }
 *       404: { description: "Invalid link, or the subscriber was deleted (text/html)" }
 *       429: { description: Too many requests }
 */
import { getClientIp } from '~/server/utils/client-ip'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { readRawBodyWithLimit } from '~/server/utils/json-body-limit'
import { escapeHtmlText } from '~/server/utils/marketing-notice-page'
import { loadPreferences, unsubscribe } from '~/server/services/newsletter/preferences'
import {
  invalidLinkPage,
  namesHtml,
  parseUnsubscribeBody,
  preferencesBody,
  sendPage,
} from '~/server/services/newsletter/pages'
import { NEWSLETTER_LINK_LIMIT } from '~/server/services/newsletter/limits'

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, NEWSLETTER_LINK_LIMIT)
  const view = await loadPreferences(getRouterParam(event, 'token') ?? '')
  if (!view) return invalidLinkPage(event)

  const params = parseUnsubscribeBody(
    String(getRequestHeader(event, 'content-type') ?? ''),
    (await readRawBodyWithLimit(event, 8192)).toString('utf8')
  )
  const oneClick = params.get('List-Unsubscribe') === 'One-Click'
  // One-click from an email for a list that is gone (deleted, or the subscription purged): nothing to leave.
  // Never widen it to every list.
  if (oneClick && view.tokenListId && !view.linkListId) {
    return sendPage(event, { title: 'You are unsubscribed', body: '<p>You were already unsubscribed.</p>' })
  }
  const scope = oneClick ? (view.linkListId ?? 'all') : (params.get('list') ?? '').trim()
  if (scope !== 'all' && !view.lists.some((list) => list.listId === scope)) {
    return sendPage(event, { status: 400, title: 'Email preferences', body: preferencesBody(view) })
  }

  const changed = await unsubscribe(view, scope, {
    clientIp: getClientIp(event) ?? null,
    userAgent: getRequestHeader(event, 'user-agent') ?? null,
  })
  const project = escapeHtmlText(view.projectName)
  const after = await loadPreferences(getRouterParam(event, 'token') ?? '')
  const remaining = after ? preferencesBody(after) : ''

  return sendPage(event, {
    title: 'You are unsubscribed',
    body: changed.length
      ? `<p>You will no longer receive ${namesHtml(changed)} from <strong>${project}</strong>.</p>${after?.lists.some((list) => list.status !== 'unsubscribed') ? remaining : ''}`
      : `<p>You were already unsubscribed.</p>`,
  })
})
