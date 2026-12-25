/**
 * @openapi
 * /api/public/o/{orgSlug}/{projectSlug}/products/{productSlug}/feedback:
 *   get:
 *     tags: [Public]
 *     summary: Public feedback board of one product
 *     description: Only non-hidden items in statuses the project shows publicly. Private products answer 404.
 *     operationId: listPublicProductFeedback
 *     parameters:
 *       - { in: path, name: orgSlug, required: true, schema: { type: string } }
 *       - { in: path, name: projectSlug, required: true, schema: { type: string } }
 *       - { in: path, name: productSlug, required: true, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string } }
 *       - { in: query, name: categoryId, schema: { type: string } }
 *       - { in: query, name: tag, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer } }
 *       - { in: query, name: limit, schema: { type: integer } }
 *     responses:
 *       200: { description: "`{ items, pagination }`" }
 *       403: { description: Project is not public }
 *       404: { description: Workspace, project or product not found }
 */
import { z } from 'zod'
import { eq, and, desc, asc, count, sql } from 'drizzle-orm'
import { createSuccessResponse } from '~/server/utils/response'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { getAnonSession } from '~/server/utils/anonymous-session'
import { validateQuery } from '~/server/utils/validation'
import { resolvePublicProject, requirePublicProduct } from '~/server/utils/project-access'
import { db } from '~/server/database/drizzle'
import { feedback, feedbackCategory, vote } from '~/server/database/schema/feedback'
import { requirePublicFeedbackBoard } from '~/server/utils/feedback-access'
import { publicFeedbackCondition } from '~/server/utils/feedback-public-status'

const querySchema = z.object({
  status: z.string().trim().min(1).max(100).optional(),
  categoryId: z.string().optional(),
  tag: z.enum(['feature_request', 'bug_report', 'improvement', 'question', 'other']).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  sortBy: z.enum(['createdAt', 'voteCount']).default('voteCount'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

export default defineEventHandler(async (event) => {
  const orgSlug = getRouterParam(event, 'orgSlug')
  const projectSlug = getRouterParam(event, 'projectSlug')
  const productSlug = getRouterParam(event, 'productSlug')

  const session = await optionalAuth(event)
  const anonSession = !session?.user ? await getAnonSession(event) : null
  const query = validateQuery(event, querySchema)

  const { project: proj } = await resolvePublicProject(orgSlug!, projectSlug!)
  requirePublicFeedbackBoard(proj)
  const prod = await requirePublicProduct(proj, productSlug!)

  const conditions = [publicFeedbackCondition(proj), eq(feedback.productId, prod.id)]
  if (query.status) conditions.push(eq(feedback.status, query.status))
  if (query.categoryId) conditions.push(eq(feedback.categoryId, query.categoryId))
  if (query.tag) {
    conditions.push(sql`coalesce(${feedback.metadata}->>'feedbackType', '') = ${query.tag}`)
  }

  const whereClause = and(...conditions)

  const sortColumn = query.sortBy === 'createdAt' ? feedback.createdAt : feedback.voteCount
  const orderFn = query.sortOrder === 'asc' ? asc : desc

  const [totalResult] = await db.select({ count: count() }).from(feedback).where(whereClause)
  const total = totalResult?.count || 0
  const offset = (query.page - 1) * query.limit

  const items = await db
    .select({ feedback: feedback, category: feedbackCategory })
    .from(feedback)
    .leftJoin(feedbackCategory, eq(feedback.categoryId, feedbackCategory.id))
    .where(whereClause)
    .orderBy(desc(feedback.isPinned), orderFn(sortColumn))
    .limit(query.limit)
    .offset(offset)

  const voterVoteMap: Map<string, 'upvote' | 'downvote'> = new Map()
  const feedbackIds = items.map((i) => i.feedback.id)
  if (feedbackIds.length > 0) {
    if (session?.user) {
      const votes = await db
        .select({ feedbackId: vote.feedbackId, type: vote.type })
        .from(vote)
        .where(eq(vote.voterUserId, session.user.id))
      votes.forEach((v) => voterVoteMap.set(v.feedbackId, v.type as 'upvote' | 'downvote'))
    } else if (anonSession) {
      const votes = await db
        .select({ feedbackId: vote.feedbackId, type: vote.type })
        .from(vote)
        .where(eq(vote.voterSessionId, anonSession.id))
      votes.forEach((v) => voterVoteMap.set(v.feedbackId, v.type as 'upvote' | 'downvote'))
    }
  }

  const result = items.map((item) => ({
    // Support-derived feedback is an internal bridge record. Keep its public
    // listing free of the original ticket body and author identity.
    // `metadata` is intentionally not returned by this public endpoint.
    id: item.feedback.id,
    productId: item.feedback.productId,
    title: item.feedback.metadata?.source === 'support_conversation' ? 'Support request' : item.feedback.title,
    body: item.feedback.metadata?.source === 'support_conversation' ? null : item.feedback.body,
    status: item.feedback.status,
    tag: item.feedback.metadata?.feedbackType || null,
    sourceLabel: item.feedback.metadata?.source === 'support_conversation' ? null : item.feedback.sourceLabel,
    voteCount: item.feedback.voteCount,
    commentCount: item.feedback.commentCount,
    authorName: item.feedback.metadata?.source === 'support_conversation' ? null : item.feedback.authorName,
    isPinned: item.feedback.isPinned,
    createdAt: item.feedback.createdAt,
    hasVoted: voterVoteMap.has(item.feedback.id),
    voteType: voterVoteMap.get(item.feedback.id) || null,
    isOwn: session?.user
      ? item.feedback.authorUserId === session.user.id
      : anonSession
        ? item.feedback.authorSessionId === anonSession.id
        : false,
    category: item.category
      ? {
          id: item.category.id,
          name: item.category.name,
          slug: item.category.slug,
          icon: item.category.icon,
          color: item.category.color,
        }
      : null,
  }))

  return createSuccessResponse({
    items: result,
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  })
})
