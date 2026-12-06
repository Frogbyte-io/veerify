/**
 * @openapi
 * /api/projects/{slug}/newsletter/subscribers:
 *   post:
 *     tags: [Newsletter]
 *     summary: Add a subscriber
 *     description: >
 *       Any project member. The person gets a confirmation email and is subscribed only once they confirm: a team
 *       member cannot give consent on someone's behalf.
 *       Suppressed addresses are accepted and ignored (`suppressed: true`).
 *     operationId: addNewsletterSubscriber
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, listIds]
 *             additionalProperties: false
 *             properties:
 *               email: { type: string, format: email }
 *               name: { type: string, maxLength: 120, nullable: true }
 *               listIds: { type: array, minItems: 1, maxItems: 20, items: { type: string } }
 *     responses:
 *       201: { description: "`data: { subscriberId, suppressed, lists: [{ listId, status }], confirmationRequired, confirmationSent }`. `confirmationRequired`: a confirmation email was due for at least one list (not for lists already confirmed, or mailed in the last 10 minutes). `confirmationSent`: the mail server accepted it." }
 *       400: { description: Validation failed }
 *       403: { description: "No project access, or Newsletter is off" }
 *       404: { description: A list does not exist in this project (`LIST_NOT_FOUND`) }
 *       429: { description: Too many adds by this member or in this project in the last hour }
 */
import { z } from 'zod'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { NEWSLETTER_LIMITS } from '~/lib/newsletter'
import { requireNewsletterProject } from '~/server/services/newsletter/admin'
import { findProjectLists, listNotFound } from '~/server/services/newsletter/lists'
import { validationFailed } from '~/server/services/newsletter/requests'
import { normalizeSubscriberEmail, subscribe } from '~/server/services/newsletter/subscribe'
import {
  NEWSLETTER_ADMIN_ADD_PROJECT_LIMIT,
  NEWSLETTER_ADMIN_ADD_USER_LIMIT,
} from '~/server/services/newsletter/limits'
import { requireRateLimit } from '~/server/utils/rate-limit'

const bodySchema = z
  .object({
    email: z.string().trim().max(254),
    name: z.string().max(NEWSLETTER_LIMITS.subscriberNameLength).nullable().optional(),
    listIds: z.array(z.string().trim().min(1).max(64)).min(1).max(NEWSLETTER_LIMITS.listsPerRequest),
  })
  .strict()

export default defineEventHandler(async (event) => {
  const { project, session } = await requireNewsletterProject(event)
  const body = await validateBody(event, bodySchema)
  const email = normalizeSubscriberEmail(body.email)
  if (!email) throw validationFailed('Enter a valid email address', [{ path: ['email'], message: 'Invalid email' }])

  const { lists, missing } = await findProjectLists(project.id, body.listIds, 'id')
  if (missing.length) throw listNotFound()
  // Charged only for adds that would be filed, so malformed requests cannot use up the project's budget.
  await requireRateLimit(event, { ...NEWSLETTER_ADMIN_ADD_USER_LIMIT, subject: session.user.id })
  await requireRateLimit(event, { ...NEWSLETTER_ADMIN_ADD_PROJECT_LIMIT, subject: project.id })

  const result = await subscribe({
    project,
    lists,
    email,
    name: body.name,
    source: 'admin',
    sourceDetail: null,
    actorUserId: session.user.id,
    userAgent: getRequestHeader(event, 'user-agent') ?? null,
  })

  setResponseStatus(event, 201)
  return createSuccessResponse({
    subscriberId: result.subscriberId,
    suppressed: result.suppressed,
    lists: result.lists,
    confirmationRequired: result.confirmationRequired,
    confirmationSent: result.confirmationSent,
  })
})
