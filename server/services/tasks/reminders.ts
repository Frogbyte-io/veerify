import { randomUUID } from 'node:crypto'
import { and, between, eq, inArray, isNull, ne } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { task, taskAssignee, taskFollower, taskProjectSettings, taskReminder } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { addDays, todayInZone } from '~/lib/task-timeline'
import { formatTaskKey, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { createLogger } from '~/server/utils/logger'
import {
  announceNotification,
  insertNotification,
  prefersNotification,
  type CreateNotificationParams,
} from '~/server/utils/notifications'
import { hasProjectAccess } from '~/server/utils/project-access'
import { queueNotificationEmail } from '~/server/services/notification-email/queue'
import { lockTaskSpaces, personalSpace, projectSpace } from './space'

const logger = createLogger('tasks')

const DEFAULT_HOUR = 9

function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** The reminder hour and timezone in a user's settings (09:00 UTC until they set them). */
export function reminderSettings(settings: { notificationPreferences?: Record<string, unknown> | null } | null): {
  hour: number
  timeZone: string
} {
  const prefs = settings?.notificationPreferences ?? {}
  const hour = prefs.taskReminderHour
  return {
    hour: typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_HOUR,
    timeZone: isTimeZone(prefs.taskReminderTimeZone) ? prefs.taskReminderTimeZone : 'UTC',
  }
}

/** Whether the reminder for `dueDate` is due: it is that date in `timeZone` and the local hour has reached `hour`. */
export function reminderDueNow(params: { dueDate: string; now: Date; timeZone: string; hour: number }): boolean {
  if (todayInZone(params.timeZone, params.now) !== params.dueDate) return false
  const localHour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: params.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(
      params.now
    )
  )
  return localHour >= params.hour
}

/**
 * The `tasks:due-reminders` job: tells each assignee of an open project task (its followers while nobody is
 * assigned; the owner of a personal task) on
 * its due date, at their reminder hour in their timezone, that it is due today. Recipients must still open the
 * project with Tasks on, and want `task_due` notifications. The `task_reminder` row (unique per task, person and
 * due date) and the notification are stored in one transaction, so a reminder goes out once, also with several
 * instances running the job, and one whose notification failed is tried again on the next run.
 */
export async function runTaskDueReminders(
  now: Date = new Date(),
  /** Test seam: runs before each claim, to change a task between the scan and the claim. */
  options: { beforeClaim?: () => Promise<void> } = {}
): Promise<{ sent: number }> {
  // Every timezone's today is within a day of the UTC date.
  const utcToday = todayInZone('UTC', now)
  const tasks = await db
    .select({
      id: task.id,
      projectId: task.projectId,
      ownerUserId: task.ownerUserId,
      number: task.number,
      title: task.title,
      dueDate: task.dueDate,
      key: taskProjectSettings.key,
      projectSettings: project.settings,
    })
    .from(task)
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .leftJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        isNull(task.deletedAt),
        ne(task.status, 'done'),
        between(task.dueDate, addDays(utcToday, -1), addDays(utcToday, 1))
      )
    )
  const live = tasks.filter(
    (row) =>
      row.dueDate &&
      (!row.projectId || isModuleEnabled(row.projectSettings as Record<string, unknown> | null, 'tasksEnabled'))
  )
  if (!live.length) return { sent: 0 }

  const projectTaskIds = live.filter((row) => row.projectId).map((row) => row.id)
  const assignees = projectTaskIds.length
    ? await db
        .select({ taskId: taskAssignee.taskId, userId: taskAssignee.userId })
        .from(taskAssignee)
        .where(inArray(taskAssignee.taskId, projectTaskIds))
    : []
  // Unassigned project tasks remind their followers instead.
  const byTask = (rows: { taskId: string; userId: string }[]) => {
    const map = new Map<string, { taskId: string; userId: string }[]>()
    for (const row of rows) {
      const bucket = map.get(row.taskId)
      if (bucket) bucket.push(row)
      else map.set(row.taskId, [row])
    }
    return map
  }
  const assigneesByTask = byTask(assignees)
  const unassignedIds = projectTaskIds.filter((id) => !assigneesByTask.has(id))
  const followers = unassignedIds.length
    ? await db
        .select({ taskId: taskFollower.taskId, userId: taskFollower.userId })
        .from(taskFollower)
        .where(inArray(taskFollower.taskId, unassignedIds))
    : []
  const followersByTask = byTask(followers)
  // Reminders already sent for these due dates need no claim (the claim below still guards against races).
  const sentRows = await db
    .select({ taskId: taskReminder.taskId, userId: taskReminder.userId, dueDate: taskReminder.dueDate })
    .from(taskReminder)
    .where(
      and(eq(taskReminder.kind, 'due'), between(taskReminder.dueDate, addDays(utcToday, -1), addDays(utcToday, 1)))
    )
  const alreadySent = new Set(sentRows.map((r) => `${r.taskId}:${r.userId}:${r.dueDate}`))
  const pairs = live
    .flatMap((row) => {
      if (!row.projectId) return [{ row, userId: row.ownerUserId! }]
      const recipients = assigneesByTask.get(row.id) ?? followersByTask.get(row.id) ?? []
      return recipients.map((r) => ({ row, userId: r.userId }))
    })
    .filter(({ row, userId }) => !alreadySent.has(`${row.id}:${userId}:${row.dueDate}`))
  if (!pairs.length) return { sent: 0 }

  const users = await db
    .select({ id: user.id, settings: user.settings })
    .from(user)
    .where(inArray(user.id, [...new Set(pairs.map((pair) => pair.userId))]))
  const settingsById = new Map(users.map((u) => [u.id, u.settings]))

  let sent = 0
  for (const { row, userId } of pairs) {
    try {
      await options.beforeClaim?.()
      if (!settingsById.has(userId)) continue
      const settings = settingsById.get(userId) ?? null
      if (!prefersNotification(settings, 'task_due')) continue
      const { hour, timeZone } = reminderSettings(settings)
      if (!reminderDueNow({ dueDate: row.dueDate!, now, timeZone, hour })) continue
      // Checked again under the task's space lock: the scan above may be stale by now (a transfer, an unassignment,
      // a new due date, Tasks switched off or access removed), and the notification carries the task's title.
      const created = await db.transaction(async (tx) => {
        await lockTaskSpaces(tx, [row.projectId ? projectSpace(row.projectId) : personalSpace(row.ownerUserId!)])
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
            projectSettings: project.settings,
          })
          .from(task)
          .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
          .leftJoin(project, eq(project.id, task.projectId))
          .where(eq(task.id, row.id))
        if (
          !live ||
          live.deletedAt ||
          live.status === 'done' ||
          live.dueDate !== row.dueDate ||
          live.projectId !== row.projectId ||
          live.ownerUserId !== row.ownerUserId
        ) {
          return null
        }
        if (live.projectId) {
          if (!isModuleEnabled(live.projectSettings as Record<string, unknown> | null, 'tasksEnabled')) return null
          // Assignees, or the followers while nobody is assigned: as the task is now, not as scanned.
          const assigneeIds = (
            await tx.select({ userId: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.taskId, row.id))
          ).map((a) => a.userId)
          let eligible = assigneeIds.includes(userId)
          if (!assigneeIds.length) {
            const [following] = await tx
              .select({ userId: taskFollower.userId })
              .from(taskFollower)
              .where(and(eq(taskFollower.taskId, row.id), eq(taskFollower.userId, userId)))
            eligible = Boolean(following)
          }
          if (!eligible || !(await hasProjectAccess(live.projectId, userId, tx))) return null
        } else if (live.ownerUserId !== userId) {
          return null
        }

        const claimed = await tx
          .insert(taskReminder)
          .values({
            id: randomUUID(),
            taskId: row.id,
            userId,
            kind: 'due',
            dueDate: live.dueDate,
            remindAt: now,
            sentAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: taskReminder.id })
        if (!claimed.length) return null
        const key = formatTaskKey(live.projectId ? (live.key ?? '') : PERSONAL_TASK_KEY, live.number)
        const params: CreateNotificationParams = {
          userId,
          type: 'task_due',
          title: `${key} is due today`,
          body: live.title,
          // A project task names its project, like links from cross-project lists (`taskHref`).
          link: live.projectId ? `/tasks/${key}?project=${encodeURIComponent(live.projectId)}` : `/tasks/${key}`,
          projectId: live.projectId ?? undefined,
        }
        // The claim and the notification commit together: a failed notification leaves the reminder for next time.
        const inserted = await insertNotification(params, tx)
        if (!inserted) throw new Error('The notification was not stored')
        // Collected into their next notification email when they chose email for due-date reminders.
        await queueNotificationEmail(tx, { notification: inserted, settings, taskId: row.id, dueDate: live.dueDate })
        return { inserted, params }
      })
      if (!created) continue
      announceNotification(created.inserted, created.params)
      sent++
    } catch (error) {
      logger.error('Failed to send a task due reminder', {
        taskId: row.id,
        userId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { sent }
}
