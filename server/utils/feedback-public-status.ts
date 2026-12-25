/**
 * Which feedback statuses the public sees (#14, #21). A project admin can keep a status private: its posts are then
 * left out of every public page (board, roadmap, changelog links, llms.txt, sitemap) and their own address answers 404,
 * like hidden posts. Project members, and a post's author on the post itself, still see them.
 */
import { and, eq, notInArray, type SQL } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import type { project } from '~/server/database/schema/feedback';
import { feedback, feedbackStatusChange } from '~/server/database/schema/feedback'

type StatusVisibility = Pick<typeof project.$inferSelect, 'hiddenFeedbackStatuses'>

export function isPublicFeedbackStatus(proj: StatusVisibility, status: string): boolean {
  return !proj.hiddenFeedbackStatuses.includes(status)
}

/** What anonymous visitors may see of one public project's feedback, apart from the product check. */
export function publicFeedbackCondition(proj: StatusVisibility & { id: string }): SQL {
  return and(
    eq(feedback.projectId, proj.id),
    eq(feedback.isHidden, false),
    proj.hiddenFeedbackStatuses.length > 0 ? notInArray(feedback.status, proj.hiddenFeedbackStatuses) : undefined
  )!
}

export type FeedbackStatusSource = { userId: string } | 'github' | 'import'

/** Adds status changes to the posts' history. Call it in the transaction that writes them. */
export async function recordFeedbackStatusChanges(
  executor: Pick<typeof db, 'insert'>,
  changes: { feedbackId: string; from: string; to: string }[],
  source: FeedbackStatusSource,
  createdAt = new Date()
): Promise<void> {
  const rows = changes
    .filter((change) => change.from !== change.to)
    .map((change) => ({
      id: crypto.randomUUID(),
      feedbackId: change.feedbackId,
      fromStatus: change.from,
      toStatus: change.to,
      source: typeof source === 'string' ? source : ('user' as const),
      actorUserId: typeof source === 'string' ? null : source.userId,
      createdAt,
    }))
  // Well under PostgreSQL's 65,535 parameters per statement
  for (let i = 0; i < rows.length; i += 1000) {
    await executor.insert(feedbackStatusChange).values(rows.slice(i, i + 1000))
  }
}
