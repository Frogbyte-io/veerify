/**
 * @openapi
 * /api/feedback:
 *   post:
 *     tags: [Feedback]
 *     summary: Create feedback
 *     description: >
 *       Creates a feedback item and auto-upvotes it for the submitter. Authentication is optional: anonymous callers are accepted subject to public project and product rules. Signed-in callers may use a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       Signed-in callers need project access. Anonymous callers need a public project and public product, and must send authorName. Rate limited (strict for anonymous callers).
 *       The response metadata includes the edit token used by the submitter edit link.
 *     operationId: createFeedback
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *       - {}
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title, body, projectId]
 *             properties:
 *               title: { type: string, minLength: 1, maxLength: 200 }
 *               body: { type: string, minLength: 1, maxLength: 5000 }
 *               projectId: { type: string, minLength: 1 }
 *               productId: { type: string, minLength: 1, description: "Defaults to the project's first product" }
 *               categoryId: { type: string, nullable: true, description: "Must belong to the project" }
 *               feedbackType: { type: string, enum: [feature_request, bug_report, improvement, question, other] }
 *               authorName: { type: string, maxLength: 100, description: "Required for anonymous callers; ignored when signed in" }
 *               authorEmail: { type: string, format: email, description: "Optional; ignored when signed in. A confirmation email with an edit link is sent when present" }
 *               attachmentIds: { type: array, maxItems: 5, items: { type: string, minLength: 1 }, description: "Ids of finalized, unattached uploads from POST /api/feedback-attachments/presign" }
 *     responses:
 *       201: { description: "Feedback created; includes the product summary" }
 *       400: { description: "Validation failed, invalid category, or missing authorName for anonymous callers" }
 *       401: { description: "Invalid personal API key" }
 *       403: { description: "No access to the project, or its Feedback tool is off (FEEDBACK_DISABLED)" }
 *       404: { description: "Project or product not found (private products answer 404 to anonymous callers, and so does a public project with Feedback off)" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { getOrCreateAnonSession } from '~/server/utils/anonymous-session'
import { validateBody, optionalTrimmedEmail, optionalTrimmedString } from '~/server/utils/validation'
import { requirePublicProject, requireProjectAccess, requireProductInProject } from '~/server/utils/project-access'
import { requirePublicFeedbackBoard, requireFeedbackOn } from '~/server/utils/feedback-access'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { db } from '~/server/database/drizzle'
import { feedback, project, feedbackCategory, vote } from '~/server/database/schema/feedback'
import { sendFeedbackConfirmationEmail } from '~/lib/email'
import { createLogger } from '~/server/utils/logger'
import { notifyProjectMembers } from '~/server/utils/notifications'
import { queueDiscordEvent } from '~/server/services/discord/dispatch'
import { createAutomaticFeedbackLink } from '~/server/utils/support-auto-link'
import { FEEDBACK_ATTACHMENT_MAX_COUNT } from '~/server/utils/feedback-attachments'
import { attachUploadsToFeedback } from '~/server/utils/feedback-attachment-access'

import { autoFileNewFeedback, lockForAutoFiling, type FiledFeedback } from '~/server/services/github/feedback-issues'
import { kickSyncOps } from '~/server/services/github/sync-kick'

const logger = createLogger('feedback')

const createFeedbackSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title too long'),
  body: z.string().min(1, 'Description is required').max(5000, 'Description too long'),
  projectId: z.string().min(1, 'Project ID is required'),
  // Defaults to the project's first product when omitted
  productId: z.string().min(1).optional(),
  categoryId: z.string().optional().nullable(),
  feedbackType: z.enum(['feature_request', 'bug_report', 'improvement', 'question', 'other']).optional(),
  authorName: optionalTrimmedString(100),
  authorEmail: optionalTrimmedEmail(),
  // Ids of finalized, unattached uploads from POST /api/feedback-attachments/presign
  attachmentIds: z.array(z.string().min(1)).max(FEEDBACK_ATTACHMENT_MAX_COUNT).optional(),
})

export default defineEventHandler(async (event) => {
  // Optional auth — allows anonymous submissions
  const session = await optionalAuth(event)

  // Anonymous submissions are rate-limited strictly (5/min) to prevent spam;
  // authenticated users get the standard limit (60/min).
  await requireRateLimit(event, {
    ...(session?.user ? rateLimits.standard : rateLimits.strict),
    identifier: session?.user ? 'feedback-post-auth' : 'feedback-post-anon',
  })

  const body = await validateBody(event, createFeedbackSchema)

  // For authenticated users submitting to private projects, verify project access
  if (session?.user) {
    requireFeedbackOn(await requireProjectAccess(body.projectId, session.user.id))
  } else {
    // Anonymous user - project must be public, with its feedback board on
    requirePublicFeedbackBoard(await requirePublicProject(body.projectId))
  }

  // Fetch project for category validation (already verified access above)
  const [proj] = await db.select().from(project).where(eq(project.id, body.projectId)).limit(1)
  if (!proj) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Project not found'),
    })
  }

  // The product must belong to the project (default product when omitted).
  // Anonymous submitters can only post to public products; a private one answers 404.
  const targetProduct = await requireProductInProject(proj.id, body.productId)
  if (!session?.user && !targetProduct.isPublic) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Product not found'),
    })
  }

  // Verify category if provided
  if (body.categoryId) {
    const [cat] = await db.select().from(feedbackCategory).where(eq(feedbackCategory.id, body.categoryId)).limit(1)
    if (!cat || cat.projectId !== proj.id) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid category for this project'),
      })
    }
  }

  // For anonymous submissions, require name
  if (!session?.user && !body.authorName) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Name is required for anonymous submissions'),
    })
  }

  // For anonymous users, get or create an anonymous session
  let anonSessionId: string | null = null
  if (!session?.user) {
    const anonSession = await getOrCreateAnonSession(event)
    anonSessionId = anonSession.id
  }

  // Generate a tokenized edit link for the submitter
  const editToken = crypto.randomUUID()
  const editTokenExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()

  const now = new Date()
  const feedbackId = crypto.randomUUID()

  let filedOnGithub: FiledFeedback | null = null
  const transactionResult = await db.transaction(async (tx) => {
    // Filed on the GitHub App automatically: its project lock comes first, before this post's other writes (the
    // contact link and the uploads lock their own rows).
    const autoFiling = await lockForAutoFiling(tx, proj.id)
    const [created] = await tx
      .insert(feedback)
      .values({
        id: feedbackId,
        projectId: body.projectId,
        productId: targetProduct.id,
        categoryId: body.categoryId || null,
        title: body.title,
        body: body.body,
        status: 'open',
        authorUserId: session?.user?.id || null,
        authorSessionId: anonSessionId,
        authorName: session?.user ? session.user.name : body.authorName || null,
        authorEmail: session?.user ? session.user.email : body.authorEmail || null,
        voteCount: 1,
        commentCount: 0,
        isPinned: false,
        isLocked: false,
        metadata: {
          editToken,
          editTokenExpiry,
          feedbackType: body.feedbackType || null,
        },
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    // Auto-upvote by the submitter so the item appears ranked without a second click
    await tx.insert(vote).values({
      id: crypto.randomUUID(),
      feedbackId: created.id,
      voterUserId: session?.user?.id || null,
      voterSessionId: anonSessionId,
      createdAt: now,
    })

    if (session?.user) {
      await createAutomaticFeedbackLink(tx, {
        projectId: proj.id,
        feedbackId: created.id,
        authorUserId: session.user.id,
        createdAt: now,
      })
    }

    if (body.attachmentIds?.length) {
      await attachUploadsToFeedback(tx, {
        attachmentIds: body.attachmentIds,
        feedbackId: created.id,
        projectId: body.projectId,
        actor: { userId: session?.user?.id ?? null, anonSessionId },
        now,
      })
    }

    // Auto-create on the App, written with the post and sent by the worker after commit (never calls GitHub here).
    if (autoFiling)
      filedOnGithub = await autoFileNewFeedback(tx, {
        project: proj,
        post: created,
        actorUserId: session?.user?.id ?? null,
      })

    return {
      createdFeedback: created,
      responseFeedback: created,
    }
  })

  const { createdFeedback, responseFeedback } = transactionResult
  if (filedOnGithub) kickSyncOps()

  // Send confirmation email if the submitter provided an email address
  const recipientEmail = session?.user ? session.user.email : body.authorEmail
  const recipientName = session?.user ? session.user.name : body.authorName

  if (recipientEmail && recipientName) {
    const origin = getRequestURL(event).origin
    const editUrl = `${origin}/feedback/${createdFeedback.id}/edit?token=${editToken}`

    sendFeedbackConfirmationEmail({
      to: recipientEmail,
      authorName: recipientName,
      feedbackTitle: createdFeedback.title,
      projectName: proj.name,
      editUrl,
    }).catch((err) =>
      logger.error('Failed to send feedback confirmation email', {
        feedbackId: createdFeedback.id,
        error: err instanceof Error ? err.message : err,
      })
    )
  }

  // Create in-app notifications for project members about the new feedback
  const authorName = createdFeedback.authorName || session?.user?.name || 'Someone'
  notifyProjectMembers(createdFeedback.projectId, session?.user?.id || null, {
    type: 'new_feedback',
    title: `New feedback: "${createdFeedback.title}"`,
    body: `Submitted by ${authorName}`,
    link: `/feedback?id=${createdFeedback.id}`,
    feedbackId: createdFeedback.id,
    actorUserId: session?.user?.id,
    actorName: authorName,
  })
  queueDiscordEvent(createdFeedback.projectId, {
    type: 'new_feedback',
    feedback: { id: createdFeedback.id, title: createdFeedback.title, body: createdFeedback.body },
    authorName,
    productName: targetProduct.name,
  })

  setResponseStatus(event, 201)
  return createSuccessResponse({
    ...responseFeedback,
    product: { id: targetProduct.id, name: targetProduct.name, slug: targetProduct.slug },
  })
})
