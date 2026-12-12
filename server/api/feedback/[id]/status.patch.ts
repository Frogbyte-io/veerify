/**
 * @openapi
 * /api/feedback/{id}/status:
 *   patch:
 *     tags: [Feedback]
 *     summary: Change feedback status
 *     description: >
 *       Sets the status and notifies subscribers and linked contacts. Project members only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       The value must be one of the project statuses: its custom statuses when defined, otherwise the system statuses (open, in_progress, planned, completed, closed, declined). The 400 message lists the allowed values.
 *     operationId: updateFeedbackStatus
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Feedback id
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, minLength: 1, maxLength: 100, description: "A status value defined for the feedback project" }
 *     responses:
 *       200: { description: "Updated feedback item" }
 *       400: { description: "Validation failed or status not allowed for this project" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to the feedback project" }
 *       404: { description: "Feedback not found" }
 */
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { validateBody } from '~/server/utils/validation'
import { db } from '~/server/database/drizzle'
import { feedback } from '~/server/database/schema/feedback'
import { allowedFeedbackStatuses, changeFeedbackStatus } from '~/server/utils/feedback-status'
import { requireFeedbackOn } from '~/server/utils/feedback-access'

const updateStatusSchema = z.object({
  status: z.string().trim().min(1).max(100),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Feedback ID is required'),
    })
  }

  const body = await validateBody(event, updateStatusSchema)

  // Verify feedback exists
  const [fb] = await db.select().from(feedback).where(eq(feedback.id, id)).limit(1)
  if (!fb) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Feedback not found'),
    })
  }

  // Only team members can change status
  requireFeedbackOn(await requireProjectAccess(fb.projectId, session.user.id))

  // Validate that the provided status is allowed for this project
  const allowedValues = await allowedFeedbackStatuses(fb.projectId)
  if (!allowedValues.includes(body.status)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(
        ErrorCode.VALIDATION_ERROR,
        `Invalid status. Allowed values: ${allowedValues.join(', ')}`
      ),
    })
  }

  // Updates and notifies members, subscribers, Discord, linked contacts and marketing reviews.
  const updated = await changeFeedbackStatus(fb, body.status, { id: session.user.id, name: session.user.name })

  return createSuccessResponse(updated)
})
