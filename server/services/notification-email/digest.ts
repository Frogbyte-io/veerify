/**
 * The `notifications:email-digest` job: one email per person with the notifications they chose email for,
 * 10 minutes after the oldest one waiting (`notification_email_queue`, filled by `queueNotificationEmail`).
 *
 * Per person, under a transaction-scoped advisory lock (so instances running the job side by side never send the
 * same rows twice): every waiting row is checked again as things are now (the task is still open, theirs and in a
 * project they can open with Tasks on; a due reminder's due date has not moved; they still want email for it) and
 * the rest go out in one message. The rows are marked sent in the same transaction, after the send was accepted. A
 * failed send counts an attempt and waits before the next one (1, 2, 4 ... 60 minutes), so a mail outage of a few
 * hours delays the email rather than losing it; after `MAX_SEND_ATTEMPTS` the rows are given up.
 *
 * The send stays inside the transaction on purpose: the advisory lock must be held until the rows are marked sent,
 * or a second instance could send them again. The mail transport's own connection and socket timeouts bound it.
 */
import { and, eq, inArray, isNull, lt, lte, min, or, sql } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import { formatTaskKey, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { sendNotificationDigestEmail } from '~/lib/email'
import type { NotificationDigestItem } from '~/lib/email-templates'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { notificationEmailQueue, userNotificationEmail } from '~/server/database/schema/notifications'
import { task, taskAssignee, taskFollower, taskProjectSettings } from '~/server/database/schema/tasks'
import { createLogger } from '~/server/utils/logger'
import { prefersNotificationChannel, type NotificationType } from '~/server/utils/notifications'
import { hasProjectAccess } from '~/server/utils/project-access'
import { safeErrorFields } from '~/server/utils/safe-error'
import { EMAIL_BATCH_WINDOW_MS } from './queue'

const logger = createLogger('notification-email')

export const MAX_SEND_ATTEMPTS = 8
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000

/** How long to wait after the `attempts`-th failed send: 1, 2, 4 ... minutes, at most an hour. */
export function retryDelayMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), MAX_RETRY_DELAY_MS)
}

/** Waiting rows that may be tried at `now`. */
function dueForAttempt(now: Date) {
  return and(
    isNull(notificationEmailQueue.sentAt),
    lt(notificationEmailQueue.attempts, MAX_SEND_ATTEMPTS),
    or(isNull(notificationEmailQueue.nextAttemptAt), lte(notificationEmailQueue.nextAttemptAt, now))
  )
}
/** People handled per run; the rest wait for the next minute. */
const USERS_PER_RUN = 200
const SENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type QueueRow = typeof notificationEmailQueue.$inferSelect

export interface DigestDeps {
  send?: typeof sendNotificationDigestEmail
  baseUrl?: string
}

export interface DigestSummary {
  emailsSent: number
  itemsSent: number
  itemsDropped: number
  failures: number
}

function appBaseUrl(deps: DigestDeps): string {
  return (deps.baseUrl ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}

/** The item as it should be shown now, or null when it no longer applies to the person. */
async function liveItem(tx: Tx, row: QueueRow, baseUrl: string): Promise<NotificationDigestItem | null> {
  if (!row.taskId) return null
  const [live] = await tx
    .select({
      projectId: task.projectId,
      ownerUserId: task.ownerUserId,
      number: task.number,
      title: task.title,
      status: task.status,
      dueDate: task.dueDate,
      deletedAt: task.deletedAt,
      key: taskProjectSettings.key,
      projectName: project.name,
      projectSettings: project.settings,
    })
    .from(task)
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .leftJoin(project, eq(project.id, task.projectId))
    .where(eq(task.id, row.taskId))
  if (!live || live.deletedAt || live.status === 'done') return null

  if (live.projectId) {
    if (!isModuleEnabled(live.projectSettings as Record<string, unknown> | null, 'tasksEnabled')) return null
    if (!(await hasProjectAccess(live.projectId, row.userId, tx))) return null
  } else if (live.ownerUserId !== row.userId) {
    return null
  }

  if (row.type === 'task_due') {
    if (live.dueDate !== row.dueDate) return null
    if (live.projectId) {
      // As the due reminder decides it: the assignees, or the followers while nobody is assigned.
      const assignees = await tx
        .select({ userId: taskAssignee.userId })
        .from(taskAssignee)
        .where(eq(taskAssignee.taskId, row.taskId))
      if (assignees.length) {
        if (!assignees.some((a) => a.userId === row.userId)) return null
      } else {
        const [following] = await tx
          .select({ userId: taskFollower.userId })
          .from(taskFollower)
          .where(and(eq(taskFollower.taskId, row.taskId), eq(taskFollower.userId, row.userId)))
        if (!following) return null
      }
    }
  } else if (row.type === 'task_assigned') {
    if (!live.projectId) return null
    const [assigned] = await tx
      .select({ userId: taskAssignee.userId })
      .from(taskAssignee)
      .where(and(eq(taskAssignee.taskId, row.taskId), eq(taskAssignee.userId, row.userId)))
    if (!assigned) return null
  } else {
    return null
  }

  const key = formatTaskKey(live.projectId ? (live.key ?? '') : PERSONAL_TASK_KEY, live.number)
  const path = live.projectId ? `/tasks/${key}?project=${encodeURIComponent(live.projectId)}` : `/tasks/${key}`
  return {
    kind: row.type === 'task_due' ? 'due' : 'assigned',
    key,
    title: live.title,
    projectName: live.projectId ? live.projectName : null,
    actorName: row.actorName,
    url: `${baseUrl}${path}`,
  }
}

/**
 * Sends the person's waiting notifications in one email, if the oldest has waited the full window (unless
 * `force`). Returns what happened; never throws for a failed send.
 */
export async function sendUserDigest(
  userId: string,
  now: Date,
  deps: DigestDeps = {},
  options: { force?: boolean } = {}
): Promise<{ sent: boolean; items: number; dropped: number; failed: boolean; skipped?: boolean }> {
  const send = deps.send ?? sendNotificationDigestEmail
  const baseUrl = appBaseUrl(deps)
  return db.transaction(async (tx) => {
    const lock = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${`notification-email:${userId}`}, 0)) as locked`
    )
    const locked = lock.rows[0]
    if (!locked?.locked) return { sent: false, items: 0, dropped: 0, failed: false, skipped: true }

    const rows = await tx
      .select()
      .from(notificationEmailQueue)
      .where(
        and(eq(notificationEmailQueue.userId, userId), dueForAttempt(now), lte(notificationEmailQueue.createdAt, now))
      )
      .orderBy(notificationEmailQueue.createdAt)
    if (!rows.length) return { sent: false, items: 0, dropped: 0, failed: false }
    // Another instance may have sent the older rows a moment ago: the window starts again from what is left.
    if (!options.force && now.getTime() - rows[0]!.createdAt.getTime() < EMAIL_BATCH_WINDOW_MS) {
      return { sent: false, items: 0, dropped: 0, failed: false, skipped: true }
    }
    const ids = rows.map((row) => row.id)
    const markSent = () =>
      tx.update(notificationEmailQueue).set({ sentAt: now }).where(inArray(notificationEmailQueue.id, ids))

    const [person] = await tx
      .select({
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
        settings: user.settings,
        address: userNotificationEmail.address,
      })
      .from(user)
      .leftJoin(userNotificationEmail, eq(userNotificationEmail.userId, user.id))
      .where(eq(user.id, userId))
    const to = person ? (person.address ?? (person.emailVerified ? person.email : null)) : null
    if (!person || !to) {
      await markSent()
      return { sent: false, items: 0, dropped: rows.length, failed: false }
    }

    const items: NotificationDigestItem[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!prefersNotificationChannel(person.settings, row.type as NotificationType, 'email')) continue
      // One line per task and kind, however often it was queued in the window.
      const dedupe = `${row.type}:${row.taskId}`
      if (seen.has(dedupe)) continue
      const item = await liveItem(tx, row, baseUrl)
      if (!item) continue
      seen.add(dedupe)
      items.push(item)
    }
    if (!items.length) {
      await markSent()
      return { sent: false, items: 0, dropped: rows.length, failed: false }
    }

    let accepted = false
    try {
      const result = await send({ to, name: person.name, items, settingsUrl: `${baseUrl}/settings?tab=notifications` })
      accepted = 'accepted' in result && result.accepted
    } catch (error) {
      logger.error('Notification email send threw', { userId, ...safeErrorFields(error) })
    }
    if (!accepted) {
      // Each row counts its own attempts, so a new row is not given up with an older one.
      for (const row of rows) {
        const attempts = row.attempts + 1
        await tx
          .update(notificationEmailQueue)
          .set({ attempts, nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)) })
          .where(eq(notificationEmailQueue.id, row.id))
      }
      return { sent: false, items: 0, dropped: 0, failed: true }
    }
    await markSent()
    return { sent: true, items: items.length, dropped: rows.length - items.length, failed: false }
  })
}

export async function runNotificationEmailDigest(
  now: Date = new Date(),
  deps: DigestDeps = {}
): Promise<DigestSummary> {
  const summary: DigestSummary = { emailsSent: 0, itemsSent: 0, itemsDropped: 0, failures: 0 }
  const cutoff = new Date(now.getTime() - EMAIL_BATCH_WINDOW_MS)
  const ready = await db
    .select({ userId: notificationEmailQueue.userId, oldest: min(notificationEmailQueue.createdAt) })
    .from(notificationEmailQueue)
    .where(dueForAttempt(now))
    .groupBy(notificationEmailQueue.userId)
    .having(lte(min(notificationEmailQueue.createdAt), cutoff))
    .orderBy(min(notificationEmailQueue.createdAt))
    .limit(USERS_PER_RUN)

  for (const { userId } of ready) {
    try {
      const result = await sendUserDigest(userId, now, deps)
      if (result.sent) summary.emailsSent++
      summary.itemsSent += result.items
      summary.itemsDropped += result.dropped
      if (result.failed) summary.failures++
    } catch (error) {
      summary.failures++
      logger.error('Failed to send a notification email', { userId, ...safeErrorFields(error) })
    }
  }

  // Sent rows are kept a week for support questions; given-up rows too.
  const before = new Date(now.getTime() - SENT_RETENTION_MS)
  await db
    .delete(notificationEmailQueue)
    .where(
      or(
        lt(notificationEmailQueue.sentAt, before),
        and(
          isNull(notificationEmailQueue.sentAt),
          sql`${notificationEmailQueue.attempts} >= ${MAX_SEND_ATTEMPTS}`,
          lt(notificationEmailQueue.createdAt, before)
        )
      )
    )
  return summary
}
