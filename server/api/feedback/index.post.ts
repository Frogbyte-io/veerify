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
 *       403: { description: "No access to the project" }
 *       404: { description: "Project or product not found (private products answer 404 to anonymous callers)" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { getOrCreateAnonSession } from '~/server/utils/anonymous-session'
import { validateBody, optionalTrimmedEmail, optionalTrimmedString } from '~/server/utils/validation'
import { requirePublicProject, requireProjectAccess, requireProductInProject } from '~/server/utils/project-access'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { db } from '~/server/database/drizzle'
import {
  feedback,
  project,
  feedbackCategory,
  vote,
  githubIntegration,
  githubIssueLink,
} from '~/server/database/schema/feedback'
import { sendFeedbackConfirmationEmail } from '~/lib/email'
import { buildIssueLabels, ensureGitHubLabels } from '~/server/utils/github'
import { createLogger } from '~/server/utils/logger'
import { notifyProjectMembers } from '~/server/utils/notifications'
import { queueDiscordEvent } from '~/server/services/discord/dispatch'
import { createAutomaticFeedbackLink } from '~/server/utils/support-auto-link'
import { FEEDBACK_ATTACHMENT_MAX_COUNT } from '~/server/utils/feedback-attachments'
import { attachUploadsToFeedback } from '~/server/utils/feedback-attachment-access'

import {
  autoFileNewFeedback,
  recordLegacyIssueOnApp,
  feedbackGithubSettingsOf,
  type FiledFeedback,
} from '~/server/services/github/feedback-issues'
import { kickSyncOps } from '~/server/services/github/sync-kick'
import { legacyCreateMayExist } from '~/server/utils/github-integration'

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

function createGitHubHeaders(accessToken: string) {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Veerify',
  }
}

async function rollbackCreatedGitHubIssue(params: {
  owner: string
  repo: string
  issueNumber: number
  accessToken: string
}) {
  const response = await fetch(
    `https://api.github.com/repos/${params.owner}/${params.repo}/issues/${params.issueNumber}`,
    {
      method: 'PATCH',
      headers: createGitHubHeaders(params.accessToken),
      body: JSON.stringify({
        state: 'closed',
        state_reason: 'not_planned',
      }),
    }
  )

  if (!response.ok) {
    const rollbackError = (await response.json().catch(() => null)) as { message?: string } | null
    logger.error('Failed to rollback auto-created GitHub issue', {
      error: rollbackError?.message || response.statusText,
    })
  }
}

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
    await requireProjectAccess(body.projectId, session.user.id)
  } else {
    // Anonymous user - project must be public
    await requirePublicProject(body.projectId)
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
  let categoryName: string | null = null
  if (body.categoryId) {
    const [cat] = await db.select().from(feedbackCategory).where(eq(feedbackCategory.id, body.categoryId)).limit(1)
    if (!cat || cat.projectId !== proj.id) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid category for this project'),
      })
    }
    categoryName = cat.name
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

  // Feedback on the GitHub App (Stage 07C2) takes over from the old integration once the project uses it: a post never
  // creates two issues.
  const appGithub = await feedbackGithubSettingsOf(proj.id)
  const [integration] =
    appGithub.mode === 'off'
      ? await db.select().from(githubIntegration).where(eq(githubIntegration.projectId, body.projectId)).limit(1)
      : []

  let createdIssue: {
    id?: number
    node_id?: string
    number: number
    html_url: string
    state: string
  } | null = null
  // A create sent through the old integration whose outcome is unknown (no answer, or a server error): GitHub may have
  // made the issue, so this post is not filed on the App as well (it can still be filed from the feedback list).
  let legacyOutcomeUnknown = false
  let legacySent = false

  if (integration?.autoCreateIssues && integration.syncEnabled && integration.accessToken) {
    const labels = buildIssueLabels({
      categoryLabel: categoryName,
      feedbackStatus: 'open',
    })

    const feedbackUrl = `${getRequestURL(event).origin}/feedback/${feedbackId}`

    try {
      await ensureGitHubLabels(integration.owner, integration.repo, labels, integration.accessToken)

      legacySent = true
      const issueResponse = await fetch(
        `https://api.github.com/repos/${integration.owner}/${integration.repo}/issues`,
        {
          method: 'POST',
          headers: createGitHubHeaders(integration.accessToken),
          body: JSON.stringify({
            title: body.title,
            body: [
              body.body?.trim() || '*No description provided*',
              '',
              `[View feedback on Veerify](${feedbackUrl})`,
            ].join('\n'),
            labels,
          }),
        }
      )

      if (!issueResponse.ok) {
        legacyOutcomeUnknown = legacyCreateMayExist({ sent: legacySent, status: issueResponse.status })
        const issueError = (await issueResponse.json().catch(() => null)) as { message?: string } | null
        logger.error('Failed to auto-create GitHub issue', {
          feedbackId,
          projectId: body.projectId,
          error: issueError?.message || issueResponse.statusText,
        })
      } else {
        createdIssue = (await issueResponse.json()) as {
          number: number
          html_url: string
          state: string
        }
      }
    } catch (error) {
      // Sent but no answer (or a later step failed): the issue may exist on GitHub.
      if (!createdIssue) legacyOutcomeUnknown = legacyCreateMayExist({ sent: legacySent, threw: true })
      logger.error('Auto-create GitHub issue failed', {
        feedbackId,
        projectId: body.projectId,
        error: error instanceof Error ? error.message : error,
      })
    }
  }

  let filedOnGithub: FiledFeedback | null = null
  const transactionResult = await (async () => {
    try {
      return await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(feedback)
          .values({
            id: feedbackId,
            projectId: body.projectId,
            productId: targetProduct.id,
            categoryId: body.categoryId || null,
            title: body.title,
            body: body.body,
            status: createdIssue ? 'in_progress' : 'open',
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

        if (createdIssue && integration) {
          // The project may have moved to the GitHub App while the issue was created (07C2): then the issue is recorded
          // there, so its close still completes the post. (The old row is read `for share`: a move waits for this.)
          const recordedOnApp = await recordLegacyIssueOnApp(tx, {
            integrationId: integration.id,
            projectId: proj.id,
            feedbackId: created.id,
            issue: createdIssue,
          })
          if (!recordedOnApp) {
            await tx.insert(githubIssueLink).values({
              id: crypto.randomUUID(),
              feedbackId: created.id,
              githubIntegrationId: integration.id,
              issueNumber: createdIssue.number,
              issueUrl: createdIssue.html_url,
              issueState: createdIssue.state,
              lastSyncAt: now,
              createdAt: now,
              updatedAt: now,
            })
          }
        }

        // Auto-create on the App, after any old-integration link (which it then sees: one issue per post), written with the post, sent by the worker after commit (never calls GitHub here).
        // Not after a successful old-integration create: that is this post's issue (and filing would take the
        // repository lock while this transaction holds the old row).
        if (!createdIssue && !legacyOutcomeUnknown)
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
    } catch (error) {
      if (createdIssue && integration?.accessToken) {
        try {
          await rollbackCreatedGitHubIssue({
            owner: integration.owner,
            repo: integration.repo,
            issueNumber: createdIssue.number,
            accessToken: integration.accessToken,
          })
        } catch (rollbackError) {
          logger.error('GitHub issue rollback request failed', {
            feedbackId,
            error: rollbackError instanceof Error ? rollbackError.message : rollbackError,
          })
        }
      }

      throw error
    }
  })()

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
