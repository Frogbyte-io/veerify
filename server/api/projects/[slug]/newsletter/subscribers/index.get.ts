/**
 * @openapi
 * /api/projects/{slug}/newsletter/subscribers:
 *   get:
 *     tags: [Newsletter]
 *     summary: List newsletter subscribers
 *     description: >
 *       Newest first, with each subscriber's lists and status. Filter by list, status (needs `listId` to mean a
 *       status on that list; otherwise any list) and a search over email and name. Any project member.
 *     operationId: listNewsletterSubscribers
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *       - { in: query, name: listId, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string, enum: [pending, confirmed, unsubscribed] } }
 *       - { in: query, name: q, schema: { type: string, maxLength: 200 } }
 *       - { in: query, name: cursor, schema: { type: string } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 50 } }
 *     responses:
 *       200: { description: "`data: { subscribers, nextCursor }`" }
 *       400: { description: Invalid query }
 *       403: { description: "No project access, or Newsletter is off" }
 *       404: { description: Project not found }
 */
import { and, desc, eq, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { newsletterList, newsletterSubscriber, newsletterSubscription } from '~/server/database/schema/newsletter'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'
import { decodeListCursor, encodeListCursor } from '~/server/utils/list-cursor'
import { NEWSLETTER_SUBSCRIPTION_STATUSES } from '~/lib/newsletter'
import { requireNewsletterProject } from '~/server/services/newsletter/admin'

const querySchema = z.object({
  listId: z.string().max(64).optional(),
  status: z.enum(NEWSLETTER_SUBSCRIPTION_STATUSES).optional(),
  q: z.string().trim().max(200).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

export default defineEventHandler(async (event) => {
  const { project } = await requireNewsletterProject(event)
  const query = validateQuery(event, querySchema)

  const conditions: SQL[] = [eq(newsletterSubscriber.projectId, project.id)]
  if (query.listId || query.status) {
    const match = and(
      sql`s.subscriber_id = ${newsletterSubscriber.id}`,
      query.listId ? sql`s.list_id = ${query.listId}` : undefined,
      query.status ? sql`s.status = ${query.status}` : undefined
    )
    conditions.push(sql`exists (select 1 from newsletter_subscription s where ${match})`)
  }
  if (query.q) {
    const pattern = `%${escapeLike(query.q)}%`
    conditions.push(or(ilike(newsletterSubscriber.email, pattern), ilike(newsletterSubscriber.name, pattern))!)
  }
  if (query.cursor) {
    const cursor = decodeListCursor(query.cursor, 'subscriber')
    conditions.push(
      or(
        lt(newsletterSubscriber.createdAt, cursor.createdAt),
        and(eq(newsletterSubscriber.createdAt, cursor.createdAt), lt(newsletterSubscriber.id, cursor.id))
      )!
    )
  }

  const rows = await db
    .select({
      id: newsletterSubscriber.id,
      email: newsletterSubscriber.email,
      name: newsletterSubscriber.name,
      timezone: newsletterSubscriber.timezone,
      contactId: newsletterSubscriber.contactId,
      createdAt: newsletterSubscriber.createdAt,
    })
    .from(newsletterSubscriber)
    .where(and(...conditions))
    .orderBy(desc(newsletterSubscriber.createdAt), desc(newsletterSubscriber.id))
    .limit(query.limit + 1)

  const page = rows.slice(0, query.limit)
  const subscriptions = page.length
    ? await db
        .select({
          subscriberId: newsletterSubscription.subscriberId,
          listId: newsletterSubscription.listId,
          listName: newsletterList.name,
          status: newsletterSubscription.status,
          source: newsletterSubscription.source,
          confirmedAt: newsletterSubscription.confirmedAt,
        })
        .from(newsletterSubscription)
        .innerJoin(newsletterList, eq(newsletterList.id, newsletterSubscription.listId))
        .where(
          inArray(
            newsletterSubscription.subscriberId,
            page.map((row) => row.id)
          )
        )
    : []

  const last = page[page.length - 1]
  return createSuccessResponse({
    subscribers: page.map((row) => ({
      ...row,
      lists: subscriptions
        .filter((sub) => sub.subscriberId === row.id)
        .map((sub) => ({
          listId: sub.listId,
          listName: sub.listName,
          status: sub.status,
          source: sub.source,
          confirmedAt: sub.confirmedAt,
        })),
    })),
    nextCursor: rows.length > query.limit && last ? encodeListCursor({ createdAt: last.createdAt, id: last.id }) : null,
  })
})
