/**
 * @openapi
 * /api/feedback/{id}:
 *   get:
 *     tags: [Feedback]
 *     summary: Get a feedback item
 *     description: >
 *       Returns one feedback item with category, author, project, product, viewer vote state and permission flags (canEdit, canDelete, canManage). Authentication is optional: anonymous callers are accepted subject to public project and product rules. Signed-in callers may use a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       Hidden items are visible only to project members and the author. Contact details and client metadata are redacted for non-members.
 *     operationId: getFeedback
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
 *     responses:
 *       200: { description: "Feedback item. `bodyHtml` is the description as sanitised HTML (markdown rendered); `githubIssue` ({ issueNumber, issueUrl, issueState }) and `githubPending` ({ error }) are set for project members only" }
 *       401: { description: "Invalid personal API key" }
 *       403: { description: "Project is not public and caller has no access" }
 *       404: { description: "Feedback not found or not public" }
 */
import { eq, and, count } from 'drizzle-orm'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { getAnonSession } from '~/server/utils/anonymous-session'
import { db } from '~/server/database/drizzle'
import {
  feedback,
  feedbackCategory,
  vote,
  project,
  product,
  feedbackSubscription,
  githubIssueLink,
} from '~/server/database/schema/feedback'
import { user } from '~/server/database/schema/auth'
import { conversation } from '~/server/database/schema/support'
import { requirePublicFeedback } from '~/server/utils/feedback-access'
import { redactClientMetadata, stripApiKeyId } from '~/server/utils/feedback-source'
import { renderMarkdown } from '~/server/utils/markdown'
import {
  githubIssuesOfFeedback,
  pendingGithubIssuesOfFeedback,
  type FeedbackGithubIssueRef,
} from '~/server/services/github/feedback-issues'

export default defineEventHandler(async (event) => {
  const session = await optionalAuth(event)
  const anonSession = !session?.user ? await getAnonSession(event) : null

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Feedback ID is required'),
    })
  }

  // Get feedback with category
  const [item] = await db
    .select({
      feedback: feedback,
      category: feedbackCategory,
    })
    .from(feedback)
    .leftJoin(feedbackCategory, eq(feedback.categoryId, feedbackCategory.id))
    .where(eq(feedback.id, id))
    .limit(1)

  if (!item) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Feedback not found'),
    })
  }

  const isOwn = session?.user
    ? item.feedback.authorUserId === session.user.id
    : anonSession
      ? item.feedback.authorSessionId === anonSession.id
      : false

  // Verify access to project and capture whether the viewer is a team member.
  let isTeamMember = false
  if (session?.user) {
    try {
      await requireProjectAccess(item.feedback.projectId, session.user.id)
      isTeamMember = true
    } catch {
      if (!isOwn) {
        await requirePublicFeedback(item.feedback, { allowHidden: isOwn })
      }
    }
  } else {
    await requirePublicFeedback(item.feedback, { allowHidden: isOwn })
  }

  let linkedConversationCount: number | null = null
  if (isTeamMember) {
    const [result] = await db.select({ count: count() }).from(conversation).where(eq(conversation.linkedFeedbackId, id))
    linkedConversationCount = result?.count ?? 0
  }

  // Get author info if feedback was created by a registered user
  let author = null
  if (item.feedback.authorUserId) {
    const [authorUser] = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
      })
      .from(user)
      .where(eq(user.id, item.feedback.authorUserId))
      .limit(1)
    author = authorUser || null
  }

  // Get project info
  const [proj] = await db
    .select({
      id: project.id,
      name: project.name,
      slug: project.slug,
      isPublic: project.isPublic,
    })
    .from(project)
    .where(eq(project.id, item.feedback.projectId))
    .limit(1)

  const [productSummary] = await db
    .select({ id: product.id, name: product.name, slug: product.slug })
    .from(product)
    .where(eq(product.id, item.feedback.productId))
    .limit(1)

  // Check if viewer has voted and which direction
  let voteType: 'upvote' | 'downvote' | null = null
  if (session?.user) {
    const [userVote] = await db
      .select()
      .from(vote)
      .where(and(eq(vote.feedbackId, id), eq(vote.voterUserId, session.user.id)))
      .limit(1)
    voteType = (userVote?.type as 'upvote' | 'downvote') || null
  } else if (anonSession) {
    const [sessionVote] = await db
      .select()
      .from(vote)
      .where(and(eq(vote.feedbackId, id), eq(vote.voterSessionId, anonSession.id)))
      .limit(1)
    voteType = (sessionVote?.type as 'upvote' | 'downvote') || null
  }

  // Check subscription status for logged-in users
  let isSubscribed = false
  let subscribeChannel: string | null = null
  if (session?.user) {
    const [sub] = await db
      .select({ id: feedbackSubscription.id, notifyChannel: feedbackSubscription.notifyChannel })
      .from(feedbackSubscription)
      .where(and(eq(feedbackSubscription.feedbackId, id), eq(feedbackSubscription.email, session.user.email)))
      .limit(1)
    isSubscribed = Boolean(sub)
    subscribeChannel = sub?.notifyChannel || null
  }

  const publicSafeFeedback =
    !isTeamMember && item.feedback.metadata?.source === 'support_conversation'
      ? {
          ...stripApiKeyId(item.feedback, isTeamMember),
          title: 'Support request',
          body: null,
          authorName: null,
          authorEmail: null,
          authorUserId: null,
          authorSessionId: null,
          metadata: null,
        }
      : {
          ...stripApiKeyId(item.feedback, isTeamMember),
          metadata: redactClientMetadata(item.feedback.metadata, isTeamMember),
        }
  const publicSafeAuthor = !isTeamMember && item.feedback.metadata?.source === 'support_conversation' ? null : author

  // GitHub details only for project members: the repository may be private (07C2). The App's link first, then the old
  // integration's (as on the list).
  let githubIssue:
    | FeedbackGithubIssueRef
    | { issueNumber: number; issueUrl: string; issueState: string | null }
    | null = null
  let githubPending: { error: string | null } | null = null
  if (isTeamMember) {
    const [appIssues, appPending] = await Promise.all([
      githubIssuesOfFeedback([item.feedback.id]),
      pendingGithubIssuesOfFeedback([item.feedback.id]),
    ])
    githubIssue = appIssues.get(item.feedback.id) ?? null
    if (!githubIssue) {
      const [legacy] = await db
        .select({
          issueNumber: githubIssueLink.issueNumber,
          issueUrl: githubIssueLink.issueUrl,
          issueState: githubIssueLink.issueState,
        })
        .from(githubIssueLink)
        .where(eq(githubIssueLink.feedbackId, item.feedback.id))
        .limit(1)
      if (legacy?.issueNumber && legacy.issueUrl) {
        githubIssue = { issueNumber: legacy.issueNumber, issueUrl: legacy.issueUrl, issueState: legacy.issueState }
      }
    }
    if (appPending.has(item.feedback.id)) githubPending = { error: appPending.get(item.feedback.id) ?? null }
  }

  return createSuccessResponse({
    ...publicSafeFeedback,
    category: item.category,
    author: publicSafeAuthor,
    project: proj,
    productId: item.feedback.productId,
    product: productSummary ?? null,
    tag: item.feedback.metadata?.feedbackType || null,
    hasVoted: voteType !== null,
    voteType,
    isOwn,
    isSubscribed,
    subscribeChannel,
    canEdit: isOwn || isTeamMember,
    canDelete: isOwn || isTeamMember,
    canManage: isTeamMember,
    linkedConversationCount,
    // The description as sanitised HTML (`renderMarkdown`: allowlisted tags, safe links, https images).
    bodyHtml: renderMarkdown(publicSafeFeedback.body ?? ''),
    githubIssue,
    githubPending,
  })
})
