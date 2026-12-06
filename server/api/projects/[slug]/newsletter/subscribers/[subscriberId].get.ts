/**
 * @openapi
 * /api/projects/{slug}/newsletter/subscribers/{subscriberId}:
 *   get:
 *     tags: [Newsletter]
 *     summary: Everything stored about a subscriber
 *     description: >
 *       The subscriber, their lists and the full consent history (who agreed to what, when, where, with which
 *       wording). This is the answer to a data access or portability request (GDPR Art. 15 and 20). IP addresses
 *       are never returned; `ipRecorded` says whether a keyed hash was kept. Any project member, from a browser
 *       session only: like every export, personal API keys get 403.
 *     operationId: getNewsletterSubscriber
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: subscriberId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`data: { subscriber, subscriptions, consentHistory }`" }
 *       403: { description: "No project access, Newsletter is off, or called with a personal API key" }
 *       404: { description: Subscriber not found }
 */
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireNewsletterProject } from '~/server/services/newsletter/admin'
import { exportSubscriber } from '~/server/services/newsletter/privacy'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'

export default defineEventHandler(async (event) => {
  // The full personal data export (design §11: exports need a browser session).
  await requireInteractiveSession(event)
  const { project } = await requireNewsletterProject(event)
  const data = await exportSubscriber(project.id, getRouterParam(event, 'subscriberId') ?? '')
  if (!data) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Subscriber not found'),
    })
  }
  return createSuccessResponse(data)
})
