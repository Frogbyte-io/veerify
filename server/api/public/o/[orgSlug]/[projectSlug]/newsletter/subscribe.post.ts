/**
 * @openapi
 * /api/public/o/{orgSlug}/{projectSlug}/newsletter/subscribe:
 *   post:
 *     tags: [Public]
 *     summary: Subscribe from the public project site
 *     description: >
 *       The signup box on the public site. `lists` are ids of lists shown on the public site; `consent` must be
 *       true, and `consentVersions` gives the consent text version shown for each chosen list (409 when one
 *       changed since). The person always gets a confirmation email first. The answer is the same whether or not the address
 *       was already subscribed.
 *     operationId: subscribeNewsletterFromPublicSite
 *     security: []
 *     parameters:
 *       - { in: path, name: orgSlug, required: true, schema: { type: string } }
 *       - { in: path, name: projectSlug, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, lists, consent, consentVersions]
 *             properties:
 *               email: { type: string, format: email }
 *               name: { type: string, maxLength: 120, nullable: true }
 *               timezone: { type: string, maxLength: 64, nullable: true }
 *               locale: { type: string, maxLength: 35, nullable: true }
 *               pageUrl: { type: string, maxLength: 2048, nullable: true }
 *               lists: { type: array, minItems: 1, maxItems: 20, items: { type: string } }
 *               consent: { type: boolean, enum: [true] }
 *               consentVersions: { type: object, additionalProperties: { type: integer }, description: List id to the consent text version shown }
 *               _hp: { type: string, description: Honeypot; must be empty }
 *     responses:
 *       202: { description: "Accepted. `data: { status: 'confirmation_sent' }`" }
 *       400: { description: "Invalid body, email address, no list chosen, or consent not given" }
 *       403: { description: Project is not public }
 *       404: { description: "Workspace, project or list not found, or Newsletter is off (`LIST_NOT_FOUND`)" }
 *       409: { description: "A list's consent text changed since the page loaded (`CONSENT_TEXT_CHANGED`)" }
 *       429: { description: Rate limit exceeded }
 */
import { resolvePublicProject } from '~/server/utils/project-access'
import { getClientIp } from '~/server/utils/client-ip'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { findProjectLists, isNewsletterOn, listNotFound } from '~/server/services/newsletter/lists'
import {
  consentRequired,
  consentTextChanged,
  readBrowserSignup,
  validationFailed,
} from '~/server/services/newsletter/requests'
import { ConsentTextChangedError, normalizeSubscriberEmail, subscribe } from '~/server/services/newsletter/subscribe'
import { NEWSLETTER_PROJECT_LIMIT, NEWSLETTER_VISITOR_LIMIT } from '~/server/services/newsletter/limits'

export default defineEventHandler(async (event) => {
  const { project } = await resolvePublicProject(
    getRouterParam(event, 'orgSlug') ?? '',
    getRouterParam(event, 'projectSlug') ?? ''
  )
  if (!isNewsletterOn(project)) throw listNotFound()

  const clientIp = getClientIp(event) ?? null
  await requireRateLimit(event, { ...NEWSLETTER_VISITOR_LIMIT, subject: `${project.id}:${clientIp ?? 'unknown'}` })
  const signup = await readBrowserSignup(event)

  if (signup.honeypot.trim() !== '') {
    setResponseStatus(event, 202)
    return createSuccessResponse({ status: 'confirmation_sent' })
  }
  if (!signup.lists.length) {
    throw validationFailed('Choose at least one newsletter', [{ path: ['lists'], message: 'Required' }])
  }
  if (!signup.consent) throw consentRequired()
  const email = normalizeSubscriberEmail(signup.email)
  if (!email) throw validationFailed('Enter a valid email address', [{ path: ['email'], message: 'Invalid email' }])

  const { lists, missing } = await findProjectLists(project.id, signup.lists, 'id')
  if (!lists.length || missing.length || lists.some((list) => !list.showOnPublicSite)) throw listNotFound()
  // The box shows each list's wording next to its own checkbox and sends the version it showed.
  if (lists.some((list) => !signup.consentVersions?.[list.id])) {
    throw validationFailed('Send the consent text version shown for each list', [
      { path: ['consentVersions'], message: 'Required' },
    ])
  }

  await requireRateLimit(event, { ...NEWSLETTER_PROJECT_LIMIT, subject: project.id })

  try {
    await subscribe({
      project,
      lists,
      email,
      name: signup.name,
      locale: signup.locale,
      timezone: signup.timezone,
      source: 'public_site',
      sourceDetail: signup.pageUrl ?? getRequestHeader(event, 'referer') ?? null,
      clientIp,
      userAgent: getRequestHeader(event, 'user-agent') ?? null,
      consentVersions: signup.consentVersions,
      sendInBackground: true,
    })
  } catch (error) {
    if (error instanceof ConsentTextChangedError) throw consentTextChanged()
    throw error
  }

  setResponseStatus(event, 202)
  return createSuccessResponse({ status: 'confirmation_sent' })
})
