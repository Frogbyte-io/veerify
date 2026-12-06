/**
 * Shared pieces of the dashboard newsletter routes (`/api/projects/{slug}/newsletter/...`).
 */
import type { H3Event } from 'h3'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { newsletterSubscription } from '~/server/database/schema/newsletter'
import { requireProjectBySlug } from '~/server/utils/project-categories'
import { requireNewsletterOn } from './lists'

/** Project access (admin when asked) and the Newsletter tool switched on. */
export async function requireNewsletterProject(event: H3Event, options: { admin?: boolean } = {}) {
  const context = await requireProjectBySlug(event, getRouterParam(event, 'slug') ?? '', options)
  requireNewsletterOn(context.project)
  return context
}

export type ListCounts = { pending: number; confirmed: number; unsubscribed: number }

/** Subscription counts per list and status. Lists without subscriptions are absent. */
export async function countSubscriptionsByList(
  projectId: string,
  listIds?: string[]
): Promise<Map<string, ListCounts>> {
  if (listIds && !listIds.length) return new Map()
  const rows = await db
    .select({
      listId: newsletterSubscription.listId,
      status: newsletterSubscription.status,
      value: sql<number>`count(*)::int`,
    })
    .from(newsletterSubscription)
    .where(
      and(
        eq(newsletterSubscription.projectId, projectId),
        listIds ? inArray(newsletterSubscription.listId, listIds) : undefined
      )
    )
    .groupBy(newsletterSubscription.listId, newsletterSubscription.status)

  const counts = new Map<string, ListCounts>()
  for (const row of rows) {
    const entry = counts.get(row.listId) ?? { pending: 0, confirmed: 0, unsubscribed: 0 }
    if (row.status in entry) entry[row.status as keyof ListCounts] = Number(row.value)
    counts.set(row.listId, entry)
  }
  return counts
}
