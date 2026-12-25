import { createError } from 'h3'
import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { feedback, feedbackStatus, feedbackSubscription, project } from '~/server/database/schema/feedback'
import { sendStatusChangeNotificationEmail } from '~/lib/email'
import { onFeedbackStatusChanged } from '~/server/services/marketing/reviews/hooks'
import { SYSTEM_STATUSES } from '~/server/utils/project-statuses'
import {
  isPublicFeedbackStatus,
  recordFeedbackStatusChanges,
  type FeedbackStatusSource,
} from '~/server/utils/feedback-public-status'
import { createLogger } from '~/server/utils/logger'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { notifyProjectMembers, notifyFeedbackSubscribers } from '~/server/utils/notifications'
import { queueDiscordEvent } from '~/server/services/discord/dispatch'
import { notifyLinkedFeedbackContacts } from '~/server/utils/feedback-support-notifications'

const logger = createLogger('feedback')

export type FeedbackRow = typeof feedback.$inferSelect

/** The status values a project's feedback may take: its custom statuses, else the system ones. */
export async function allowedFeedbackStatuses(
  projectId: string,
  executor: Pick<typeof db, 'select'> = db
): Promise<string[]> {
  const customStatuses = await executor.select().from(feedbackStatus).where(eq(feedbackStatus.projectId, projectId))
  return customStatuses.length > 0 ? customStatuses.map((s) => s.value) : SYSTEM_STATUSES.map((s) => s.value)
}

/**
 * Sets a feedback post's status and, when it changed, tells everyone the feedback status route tells:
 * project members, subscribers (in-app and email), Discord, linked support contacts and the marketing
 * review hook. Callers check access and that `status` is allowed.
 *
 * With `onlyFromCurrent`, the post changes only if its status is still `fb.status`; otherwise (someone
 * changed it meanwhile, e.g. a second click) nothing is written or sent and the result is null.
 */
export async function changeFeedbackStatus(
  fb: FeedbackRow,
  status: string,
  actor: { id: string; name: string },
  options: { onlyFromCurrent?: boolean } = {}
): Promise<FeedbackRow | null> {
  const change = await db.transaction(async (tx) => {
    // The status being replaced, not the one the caller read: the history and the notices name it.
    const [before] = await tx.select().from(feedback).where(eq(feedback.id, fb.id)).for('no key update')
    if (!before || (options.onlyFromCurrent && before.status !== fb.status)) return null
    const updated = await writeFeedbackStatus(tx, before, status, { userId: actor.id })
    return updated ? { before, updated } : null
  })
  if (!change) {
    if (options.onlyFromCurrent) return null
    // Deleted between the caller's lookup and this update: same answer as the lookup would give.
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Feedback not found'),
    })
  }
  if (change.updated.status !== change.before.status) {
    await announceFeedbackStatusChange(change.before, change.updated, actor)
  }
  return change.updated
}

/**
 * The write half of `changeFeedbackStatus`, in the caller's transaction, with the change added to the post's history.
 * Writes only while the status is still `fb.status`; otherwise (someone changed it meanwhile) the result is null. Call
 * `announceFeedbackStatusChange` once it has committed and the status changed.
 */
export async function writeFeedbackStatus(
  executor: Pick<typeof db, 'update' | 'insert'>,
  fb: FeedbackRow,
  status: string,
  source: FeedbackStatusSource
): Promise<FeedbackRow | null> {
  const now = new Date()
  const [updated] = await executor
    .update(feedback)
    .set({ status, updatedAt: now })
    .where(and(eq(feedback.id, fb.id), eq(feedback.status, fb.status)))
    .returning()
  if (!updated) return null
  await recordFeedbackStatusChanges(executor, [{ feedbackId: fb.id, from: fb.status, to: status }], source, now)
  return updated
}

/**
 * Tells everyone the feedback status route tells about a status change (`fb` before, `updated` after): project
 * members, subscribers (in-app and email), Discord, linked support contacts and the marketing review hook. Moved to a
 * status the project keeps private, only the team hears of it: members, Discord and the review hook.
 */
export async function announceFeedbackStatusChange(
  fb: FeedbackRow,
  updated: FeedbackRow,
  actor: { id: string; name: string }
): Promise<void> {
  const id = fb.id
  const [proj] = await db
    .select({ hiddenFeedbackStatuses: project.hiddenFeedbackStatuses })
    .from(project)
    .where(eq(project.id, fb.projectId))
  const tellPublic = !proj || isPublicFeedbackStatus(proj, updated.status)
  const notifParams = {
    type: 'status_change' as const,
    title: `Status changed to "${updated.status}"`,
    body: updated.title,
    link: `/feedback?id=${id}`,
    feedbackId: id,
    actorUserId: actor.id,
    actorName: actor.name,
  }

  // In-app notifications for team members, then for non-team-member subscribers (app/both
  // channel) so a subscribed team member is not notified (and pushed) twice. Not awaited.
  void notifyProjectMembers(fb.projectId, actor.id, notifParams).then((memberIds) =>
    tellPublic
      ? notifyFeedbackSubscribers(id, actor.id, memberIds, { ...notifParams, projectId: fb.projectId })
      : undefined
  )
  queueDiscordEvent(fb.projectId, {
    type: 'status_change',
    feedback: { id, title: updated.title },
    from: fb.status,
    to: updated.status,
    actorName: actor.name,
  })

  if (tellPublic) await tellPublicOfStatusChange(fb, updated, actor)

  // Marketing review requests for shipped statuses. Never throws into this flow.
  await onFeedbackStatusChanged(id)
}

/** Emails subscribers and the contacts of linked support conversations. */
async function tellPublicOfStatusChange(
  fb: FeedbackRow,
  updated: FeedbackRow,
  actor: { id: string; name: string }
): Promise<void> {
  const id = fb.id
  const subscribedEmails = new Set<string>()

  // Email notifications for subscribers (email/both channel)
  try {
    const subscribers = await db.select().from(feedbackSubscription).where(eq(feedbackSubscription.feedbackId, id))
    const emailRecipients = subscribers.filter((s) => s.notifyChannel === 'email' || s.notifyChannel === 'both')

    const baseUrl = process.env.BETTER_AUTH_URL || 'http://localhost:3000'
    const notificationResults = await Promise.allSettled(
      emailRecipients.map((sub) => {
        const unsubscribeUrl = `${baseUrl}/api/feedback/${id}/unsubscribe?token=${sub.token}`
        const boardUrl = baseUrl
        return sendStatusChangeNotificationEmail({
          to: sub.email,
          feedbackTitle: updated.title,
          newStatus: updated.status,
          boardUrl,
          unsubscribeUrl,
        })
      })
    )

    for (const [index, result] of notificationResults.entries()) {
      if (result.status === 'fulfilled') {
        const email = emailRecipients[index]?.email
        if (email) subscribedEmails.add(email.trim().toLowerCase())
      } else {
        logger.error('Failed to send status notification', {
          feedbackId: id,
          email: emailRecipients[index]?.email,
          error: result.reason instanceof Error ? result.reason.message : result.reason,
        })
      }
    }
  } catch (err) {
    logger.error('Failed to fetch subscribers for status notification', {
      feedbackId: id,
      error: err instanceof Error ? err.message : err,
    })
  }

  await notifyLinkedFeedbackContacts({
    feedbackId: id,
    feedbackTitle: updated.title,
    projectId: fb.projectId,
    status: updated.status,
    subscribedEmails,
    actorUserId: actor.id,
    actorName: actor.name,
  })
}
