/**
 * @openapi
 * /api/v1/newsletter/subscribers:
 *   post:
 *     tags: [Newsletter]
 *     summary: Subscribe someone to newsletter lists from a website backend
 *     description: >
 *       Takes a project server key (`Authorization: Bearer vfy_srv_...`), never a browser. Subscribes the address
 *       to the named lists of the key's project. New subscriptions are `pending` and the person gets a
 *       confirmation email (double opt-in). Pass `consent.confirmed: true` only when your site already collected
 *       and can prove consent, and only for lists that allow it (`apiConsentAllowed`); the subscription then starts
 *       `confirmed` and the consent history records the attestation. Someone who unsubscribed always has to
 *       confirm again. Addresses suppressed in the workspace are accepted and ignored (`suppressed: true`).
 *       Calling again for a confirmed subscriber changes nothing except name, locale, timezone and fields.
 *     operationId: subscribeNewsletterFromServer
 *     security:
 *       - serverKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, lists]
 *             additionalProperties: false
 *             properties:
 *               email: { type: string, format: email }
 *               name: { type: string, maxLength: 120, nullable: true }
 *               locale: { type: string, maxLength: 35, nullable: true }
 *               timezone: { type: string, maxLength: 64, nullable: true, description: 'IANA zone, e.g. Europe/Oslo. Used for sending in the recipient''s timezone.' }
 *               fields: { type: object, additionalProperties: { type: string, maxLength: 500 }, maxProperties: 10 }
 *               lists: { type: array, minItems: 1, maxItems: 20, items: { type: string }, description: List slugs or ids }
 *               consent:
 *                 type: object
 *                 additionalProperties: false
 *                 required: [confirmed]
 *                 properties:
 *                   confirmed: { type: boolean, enum: [true] }
 *                   text: { type: string, maxLength: 1000, description: Wording the person agreed to; defaults to the list's consent text }
 *                   at: { type: string, format: date-time, description: When they agreed; defaults to now }
 *                   source: { type: string, maxLength: 2048, description: Where they agreed, e.g. the signup page URL }
 *               metadata:
 *                 type: object
 *                 additionalProperties: false
 *                 properties:
 *                   pageUrl: { type: string, maxLength: 2048 }
 *                   clientIp: { type: string, maxLength: 64, description: "The visitor's IP; stored only as a keyed hash in the consent history" }
 *                   userAgent: { type: string, maxLength: 2048 }
 *     responses:
 *       200: { description: "`data: { subscriberId, suppressed, lists: [{ listId, status }], confirmationRequired }`" }
 *       400: { description: Invalid body or email address }
 *       401: { description: "Missing, unknown or revoked server key" }
 *       403: { description: "Newsletter is off (`NEWSLETTER_DISABLED`), or a list does not accept attested consent (`CONSENT_NOT_ALLOWED`)" }
 *       404: { description: "A named list does not exist in the key's project (`LIST_NOT_FOUND`)" }
 *       413: { description: Body larger than 16 KiB }
 *       429: { description: Rate limit exceeded }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project, projectApiKey } from '~/server/database/schema/feedback'
import { requireServerKey } from '~/server/utils/app-keys'
import { createLogger } from '~/server/utils/logger'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { readJsonBodyWithLimit } from '~/server/utils/json-body-limit'
import { createErrorResponse, createSuccessResponse } from '~/server/utils/response'
import { NEWSLETTER_LIMITS } from '~/lib/newsletter'
import { findProjectLists, newsletterOff, isNewsletterOn } from '~/server/services/newsletter/lists'
import { apiSubscribeSchema, validationFailed } from '~/server/services/newsletter/requests'
import { normalizeSubscriberEmail, subscribe } from '~/server/services/newsletter/subscribe'
import { NEWSLETTER_API_IP_LIMIT, NEWSLETTER_API_KEY_LIMIT } from '~/server/services/newsletter/limits'

const logger = createLogger('newsletter-api')

/** Clock skew tolerated for `consent.at` in the future. */
const FUTURE_SKEW_MS = 5 * 60_000

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, NEWSLETTER_API_IP_LIMIT)
  const key = await requireServerKey(event)
  await requireRateLimit(event, { ...NEWSLETTER_API_KEY_LIMIT, subject: key.id })

  const [projectRow] = await db.select().from(project).where(eq(project.id, key.projectId)).limit(1)
  if (!projectRow || !isNewsletterOn(projectRow)) throw newsletterOff()

  const parsed = apiSubscribeSchema.safeParse(await readJsonBodyWithLimit(event, NEWSLETTER_LIMITS.bodyBytes))
  if (!parsed.success) throw validationFailed('Request validation failed', parsed.error.issues)
  const body = parsed.data

  const email = normalizeSubscriberEmail(body.email)
  if (!email) throw validationFailed('Enter a valid email address', [{ path: ['email'], message: 'Invalid email' }])

  const { lists, missing } = await findProjectLists(projectRow.id, body.lists, 'slugOrId')
  if (missing.length) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse('LIST_NOT_FOUND', 'No list with that slug or id in this project', { lists: missing }),
    })
  }

  let attestation: { consentText: string | null; occurredAt: Date } | null = null
  if (body.consent) {
    const refused = lists.filter((list) => !list.apiConsentAllowed).map((list) => list.slug)
    if (refused.length) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
        data: createErrorResponse(
          'CONSENT_NOT_ALLOWED',
          'These lists require the person to confirm by email. A project admin can allow attested consent in the list settings.',
          { lists: refused }
        ),
      })
    }
    const occurredAt = body.consent.at ? new Date(body.consent.at) : new Date()
    if (occurredAt.getTime() > Date.now() + FUTURE_SKEW_MS) {
      throw validationFailed('consent.at cannot be in the future', [
        { path: ['consent', 'at'], message: 'In the future' },
      ])
    }
    attestation = { consentText: body.consent.text ?? null, occurredAt }
  }

  const result = await subscribe({
    project: projectRow,
    lists,
    email,
    name: body.name,
    locale: body.locale,
    timezone: body.timezone,
    fields: body.fields,
    source: 'api',
    sourceDetail: body.consent?.source ?? body.metadata?.pageUrl ?? `Server key ${key.keyPrefix}`,
    clientIp: body.metadata?.clientIp ?? null,
    userAgent: body.metadata?.userAgent ?? null,
    apiKeyId: key.id,
    attestation,
  })

  // Fire-and-forget: a failed bookkeeping write must not fail the signup.
  Promise.resolve(db.update(projectApiKey).set({ lastUsedAt: new Date() }).where(eq(projectApiKey.id, key.id))).catch(
    (error) =>
      logger.error('Failed to update server key lastUsedAt', {
        keyId: key.id,
        error: error instanceof Error ? error.message : error,
      })
  )

  return createSuccessResponse({
    subscriberId: result.subscriberId,
    suppressed: result.suppressed,
    lists: result.lists,
    confirmationRequired: result.confirmationRequired,
  })
})
