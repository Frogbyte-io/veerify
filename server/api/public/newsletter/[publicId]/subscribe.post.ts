/**
 * @openapi
 * /api/public/newsletter/{publicId}/subscribe:
 *   post:
 *     tags: [Public]
 *     summary: Subscribe to a newsletter list from a browser
 *     description: >
 *       For signup forms on a customer's website. Off unless the list has website signups switched on, and
 *       accepted only from the list's allowed origins (checked against the `Origin` header; CORS is granted to
 *       those origins only). `consent` must be true: show an unticked checkbox with the list's consent text.
 *       The person always gets a confirmation email first (double opt-in). `lists` may name the public ids of
 *       other lists of the same project that accept website signups from this origin. The `_hp` honeypot must be
 *       empty. Accepts JSON or form-encoded fields (`email`, `name`, `timezone`, `locale`, `lists`, `consent`,
 *       `consent_version`, `_page_url`, `_hp`). A form-encoded post that accepts `text/html` (a plain HTML form)
 *       gets a "check your email" page instead of JSON. Optionally send the consent text version the form showed
 *       (`consentVersions` keyed by public id in JSON, or `consent_version` for this list); a stale version is
 *       refused with 409 so the consent history never records wording the visitor did not see. The answer is
 *       the same whether or not the address was already subscribed.
 *     operationId: subscribeNewsletterFromBrowser
 *     security: []
 *     parameters:
 *       - in: path
 *         name: publicId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Plain HTML form post (form-encoded, accepts text/html): a \"check your email\" page (text/html)" }
 *       202: { description: "Accepted; a confirmation email is on its way. `data: { status: 'confirmation_sent' }`" }
 *       400: { description: "Invalid body, email address, or consent not given" }
 *       403: { description: "Origin not allowed (`ORIGIN_NOT_ALLOWED`)" }
 *       409: { description: "The list's consent text changed since the form was shown (`CONSENT_TEXT_CHANGED`)" }
 *       404: { description: "Unknown list, website signups off, or Newsletter off (`LIST_NOT_FOUND`)" }
 *       413: { description: Body larger than 16 KiB }
 *       415: { description: Unsupported content type }
 *       429: { description: Rate limit exceeded }
 */
import { signupSentPage, wantsSignupPage } from '~/server/services/newsletter/pages'
import { createLogger } from '~/server/utils/logger'
import { getClientIp } from '~/server/utils/client-ip'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse } from '~/server/utils/response'
import { originAllowed } from '~/lib/support-forms'
import { findListByPublicId, findProjectLists, isNewsletterOn, listNotFound } from '~/server/services/newsletter/lists'
import {
  consentRequired,
  consentTextChanged,
  readBrowserSignup,
  validationFailed,
} from '~/server/services/newsletter/requests'
import { ConsentTextChangedError, normalizeSubscriberEmail, subscribe } from '~/server/services/newsletter/subscribe'
import { NEWSLETTER_PROJECT_LIMIT, NEWSLETTER_VISITOR_LIMIT } from '~/server/services/newsletter/limits'
import { setNewsletterCorsHeaders } from '~/server/services/newsletter/cors'

const logger = createLogger('newsletter-browser')

export default defineEventHandler(async (event) => {
  const found = await findListByPublicId(getRouterParam(event, 'publicId') ?? '')
  // Indistinguishable from an unknown id, so a list with website signups off reveals nothing.
  if (!found || !found.list.browserSignupsEnabled || !isNewsletterOn(found.project)) throw listNotFound()
  const { list, project } = found

  const origin = getRequestHeader(event, 'origin') ?? null
  if (!originAllowed(origin, list.allowedOrigins)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse('ORIGIN_NOT_ALLOWED', 'This origin may not sign people up to this list'),
    })
  }
  setNewsletterCorsHeaders(event, origin as string)

  const clientIp = getClientIp(event) ?? null
  await requireRateLimit(event, { ...NEWSLETTER_VISITOR_LIMIT, subject: `${list.id}:${clientIp ?? 'unknown'}` })
  const signup = await readBrowserSignup(event)

  if (signup.honeypot.trim() !== '') {
    logger.info('Dropped a newsletter signup that filled the honeypot', { listId: list.id })
    if (wantsSignupPage(event)) return signupSentPage(event)
    setResponseStatus(event, 202)
    return createSuccessResponse({ status: 'confirmation_sent' })
  }
  if (!signup.consent) throw consentRequired()

  const email = normalizeSubscriberEmail(signup.email)
  if (!email) throw validationFailed('Enter a valid email address', [{ path: ['email'], message: 'Invalid email' }])

  const extra = await findProjectLists(project.id, signup.lists, 'publicId')
  const usable = extra.lists.filter(
    (other) => other.browserSignupsEnabled && originAllowed(origin, other.allowedOrigins)
  )
  if (extra.missing.length || usable.length !== extra.lists.length) throw listNotFound()

  // Charged only for signups that would be filed, so junk cannot block real visitors.
  await requireRateLimit(event, { ...NEWSLETTER_PROJECT_LIMIT, subject: project.id })

  // Versions the form showed, keyed by list id. Optional for website forms; when sent, stale wording is refused.
  const consentVersions: Record<string, number> = {}
  for (const item of [list, ...usable]) {
    const seen = signup.consentVersions?.[item.publicId] ?? (item.id === list.id ? signup.consentVersion : null)
    if (seen) consentVersions[item.id] = seen
  }

  try {
    await subscribe({
      project,
      lists: [list, ...usable],
      email,
      name: signup.name,
      locale: signup.locale,
      timezone: signup.timezone,
      source: 'form',
      sourceDetail: signup.pageUrl ?? getRequestHeader(event, 'referer') ?? origin,
      clientIp,
      userAgent: getRequestHeader(event, 'user-agent') ?? null,
      consentVersions,
      sendInBackground: true,
    })
  } catch (error) {
    if (error instanceof ConsentTextChangedError) throw consentTextChanged()
    throw error
  }

  // The same answer for new, pending, confirmed and suppressed addresses.
  if (wantsSignupPage(event)) return signupSentPage(event)
  setResponseStatus(event, 202)
  return createSuccessResponse({ status: 'confirmation_sent' })
})
