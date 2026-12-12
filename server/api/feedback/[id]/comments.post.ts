/**
 * @openapi
 * /api/feedback/{id}/comments:
 *   post:
 *     tags: [Feedback]
 *     summary: Add a comment
 *     description: >
 *       Adds a comment and notifies the team and subscribers (not for internal notes). Authentication is optional: anonymous callers are accepted subject to public project and product rules. Signed-in callers may use a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       Anonymous callers must send authorName. Only project members may post internal comments. Locked feedback rejects new comments. Rate limited.
 *     operationId: createFeedbackComment
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *       - {}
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
 *             required: [body]
 *             properties:
 *               body: { type: string, minLength: 1, maxLength: 5000 }
 *               parentCommentId: { type: string, nullable: true, description: "Reply to a comment on the same feedback item" }
 *               isInternal: { type: boolean, default: false, description: "Internal note visible to project members only" }
 *               authorName: { type: string, maxLength: 100, description: "Required for anonymous callers; ignored when signed in" }
 *               authorEmail: { type: string, format: email, description: "Ignored when signed in" }
 *     responses:
 *       201: { description: "Comment created" }
 *       400: { description: "Validation failed, invalid parent comment, or missing authorName for anonymous callers" }
 *       401: { description: "Invalid personal API key" }
 *       403: { description: "Feedback is locked, not accessible, or internal comment by a non-member" }
 *       404: { description: "Feedback not found" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { eq, sql } from 'drizzle-orm'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { getOrCreateAnonSession } from '~/server/utils/anonymous-session'
import { validateBody, optionalTrimmedEmail, optionalTrimmedString } from '~/server/utils/validation'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { db } from '~/server/database/drizzle'
import { feedback, feedbackComment, feedbackSubscription } from '~/server/database/schema/feedback'
import { user } from '~/server/database/schema/auth'
import { sendNewCommentNotificationEmail } from '~/lib/email'
import { createLogger } from '~/server/utils/logger'
import { notifyProjectMembers, notifyFeedbackSubscribers } from '~/server/utils/notifications'
import { queueDiscordEvent } from '~/server/services/discord/dispatch'
import { requirePublicFeedback, requireFeedbackOn } from '~/server/utils/feedback-access'

const logger = createLogger('feedback')

const createCommentSchema = z.object({
  body: z.string().min(1, 'Comment body is required').max(5000, 'Comment too long'),
  parentCommentId: z.string().optional().nullable(),
  isInternal: z.boolean().optional().default(false),
  authorName: optionalTrimmedString(100),
  authorEmail: optionalTrimmedEmail(),
})

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, { ...rateLimits.standard, identifier: 'feedback-comment' })

  const session = await optionalAuth(event)
  const body = await validateBody(event, createCommentSchema)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Feedback ID is required'),
    })
  }

  // Verify feedback exists and is not locked
  const [fb] = await db.select().from(feedback).where(eq(feedback.id, id)).limit(1)
  if (!fb) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Feedback not found'),
    })
  }

  if (fb.isLocked) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse(ErrorCode.FORBIDDEN, 'This feedback is locked and does not accept new comments'),
    })
  }

  // Verify access - internal comments require team membership
  let isTeamMember = false
  if (session?.user) {
    try {
      requireFeedbackOn(await requireProjectAccess(fb.projectId, session.user.id))
      isTeamMember = true
    } catch {
      await requirePublicFeedback(fb)
    }
  } else {
    await requirePublicFeedback(fb)
  }

  // Internal comments require team membership
  if (body.isInternal && !isTeamMember) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse(ErrorCode.FORBIDDEN, 'Only team members can post internal comments'),
    })
  }

  // Anonymous users must provide a name
  if (!session?.user && !body.authorName) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Name is required for anonymous comments'),
    })
  }

  // Validate parent comment if provided
  if (body.parentCommentId) {
    const [parent] = await db
      .select()
      .from(feedbackComment)
      .where(eq(feedbackComment.id, body.parentCommentId))
      .limit(1)
    if (!parent || parent.feedbackId !== id) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid parent comment'),
      })
    }
  }

  // For anonymous users, get or create an anonymous session
  let anonSessionId: string | null = null
  if (!session?.user) {
    const anonSession = await getOrCreateAnonSession(event)
    anonSessionId = anonSession.id
  }

  const now = new Date()
  const [created] = await db
    .insert(feedbackComment)
    .values({
      id: crypto.randomUUID(),
      feedbackId: id,
      parentCommentId: body.parentCommentId || null,
      body: body.body,
      authorUserId: session?.user?.id || null,
      authorSessionId: anonSessionId,
      authorName: session?.user ? session.user.name : body.authorName || null,
      authorEmail: session?.user ? session.user.email : body.authorEmail || null,
      isInternal: body.isInternal,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  // Increment comment count on the feedback item
  await db
    .update(feedback)
    .set({ commentCount: sql`${feedback.commentCount} + 1`, updatedAt: now })
    .where(eq(feedback.id, id))

  // Fetch author info for the response
  let author = null
  if (session?.user) {
    const [authorUser] = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
      })
      .from(user)
      .where(eq(user.id, session.user.id))
      .limit(1)
    author = authorUser || null
  }

  // Notify about the new public comment (skip internal notes)
  if (!created.isInternal) {
    const actorName = created.authorName || author?.name || 'Someone'
    const notifParams = {
      type: 'new_comment' as const,
      title: `New comment by ${actorName}`,
      body: fb.title,
      link: `/feedback?id=${id}`,
      feedbackId: id,
      actorUserId: session?.user?.id,
      actorName: actorName,
    }

    // In-app notifications for team members, then for non-team-member subscribers (app/both
    // channel) so a subscribed team member is not notified (and pushed) twice. Not awaited.
    void notifyProjectMembers(fb.projectId, session?.user?.id || null, notifParams).then((memberIds) =>
      notifyFeedbackSubscribers(id, session?.user?.id || null, memberIds, {
        ...notifParams,
        projectId: fb.projectId,
      })
    )
    queueDiscordEvent(fb.projectId, {
      type: 'new_comment',
      feedback: { id, title: fb.title },
      comment: { body: created.body },
      authorName: actorName,
    })

    // Email notifications for subscribers (email/both channel)
    try {
      const subscribers = await db.select().from(feedbackSubscription).where(eq(feedbackSubscription.feedbackId, id))
      const emailRecipients = subscribers.filter(
        (sub) => sub.email !== created.authorEmail && (sub.notifyChannel === 'email' || sub.notifyChannel === 'both')
      )
      const baseUrl = process.env.BETTER_AUTH_URL || 'http://localhost:3000'

      const notificationResults = await Promise.allSettled(
        emailRecipients.map((sub) => {
          const unsubscribeUrl = `${baseUrl}/api/feedback/${id}/unsubscribe?token=${sub.token}`
          return sendNewCommentNotificationEmail({
            to: sub.email,
            feedbackTitle: fb.title,
            commenterName: actorName,
            commentBody: created.body,
            boardUrl: baseUrl,
            unsubscribeUrl,
          })
        })
      )

      for (const [index, result] of notificationResults.entries()) {
        if (result.status === 'rejected') {
          logger.error('Failed to send comment notification', {
            feedbackId: id,
            email: emailRecipients[index]?.email,
            error: result.reason instanceof Error ? result.reason.message : result.reason,
          })
        }
      }
    } catch (err) {
      logger.error('Failed to fetch subscribers for comment notification', {
        feedbackId: id,
        error: err instanceof Error ? err.message : err,
      })
    }
  }

  setResponseStatus(event, 201)
  return createSuccessResponse({
    ...created,
    author,
    canEdit: Boolean(isTeamMember || session?.user || anonSessionId),
    canDelete: Boolean(isTeamMember || session?.user || anonSessionId),
    isEdited: false,
  })
})
