import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, isNull, lte } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { task, taskProjectSettings, taskReminder } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { formatTaskKey, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { createLogger } from '~/server/utils/logger'
import type { TaskWriteChecks } from './counter'
import {
  announceNotification,
  insertNotification,
  prefersNotification,
  type CreateNotificationParams,
} from '~/server/utils/notifications'
import { hasProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { lockLiveTask, lockTaskSpaces, personalSpace, projectSpace, type SpaceRef } from './space'

const logger = createLogger('tasks')

/** Pending custom reminders one person may have on one task. */
export const MAX_PENDING_REMINDERS = 20
/** Due custom reminders sent per job run (oldest first); the rest wait for the next run. */
const SWEEP_LIMIT = 500

export type TaskReminderDto = { id: string; remindAt: string }

function fail(statusCode: 400 | 404, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : 'Not Found',
    data: createErrorResponse(statusCode === 400 ? ErrorCode.VALIDATION_ERROR : ErrorCode.NOT_FOUND, message),
  })
}

const mine = (taskId: string, userId: string) =>
  and(
    eq(taskReminder.taskId, taskId),
    eq(taskReminder.userId, userId),
    eq(taskReminder.kind, 'custom'),
    isNull(taskReminder.sentAt)
  )

/** The caller's own pending custom reminders on a task, soonest first. */
export async function listMyTaskReminders(taskId: string, userId: string): Promise<TaskReminderDto[]> {
  const rows = await db
    .select({ id: taskReminder.id, remindAt: taskReminder.remindAt })
    .from(taskReminder)
    .where(mine(taskId, userId))
    .orderBy(asc(taskReminder.remindAt))
  return rows.map((row) => ({ id: row.id, remindAt: row.remindAt.toISOString() }))
}

/** Adds a reminder for the caller at `remindAt` (in the future), under the task space lock. */
export async function addTaskReminder(
  spaceRef: SpaceRef,
  taskId: string,
  userId: string,
  remindAt: Date,
  now: Date = new Date(),
  options: TaskWriteChecks = {}
): Promise<TaskReminderDto> {
  if (remindAt.getTime() <= now.getTime()) fail(400, 'Pick a time in the future')
  const row = await db.transaction(async (tx) => {
    await lockLiveTask(tx, spaceRef, taskId)
    await options.guard?.(tx)
    const [pending] = await tx.select({ value: count() }).from(taskReminder).where(mine(taskId, userId))
    if ((pending?.value ?? 0) >= MAX_PENDING_REMINDERS) {
      fail(400, `A task can have at most ${MAX_PENDING_REMINDERS} reminders for you`)
    }
    const [inserted] = await tx
      .insert(taskReminder)
      .values({ id: randomUUID(), taskId, userId, kind: 'custom', remindAt })
      .returning()
    options.beforeCommit?.()
    return inserted!
  })
  return { id: row.id, remindAt: row.remindAt.toISOString() }
}

/** Removes one of the caller's pending reminders on the task (404 for anything else). */
export async function deleteTaskReminder(
  spaceRef: SpaceRef,
  taskId: string,
  userId: string,
  reminderId: string
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLiveTask(tx, spaceRef, taskId)
    const deleted = await tx
      .delete(taskReminder)
      .where(and(eq(taskReminder.id, reminderId), mine(taskId, userId)))
      .returning({ id: taskReminder.id })
    if (!deleted.length) fail(404, 'Reminder not found')
  })
}

/**
 * Sends custom reminders whose time has come, oldest first. Each is handled in one transaction that locks the task's
 * space, re-reads the reminder (still unsent, `for update`) and the live task, and re-checks Tasks on and the
 * recipient's access; it then marks the reminder sent and inserts the notification together (realtime and push after
 * the commit). A reminder whose task is Done or deleted, or whose recipient can no longer open it, is marked sent
 * without a notification. One whose task moved to another space since the scan waits for the next run.
 */
export async function runCustomTaskReminders(
  now: Date = new Date(),
  /** Test seam: runs before each claim, to change a task between the scan and the claim. */
  options: { beforeClaim?: () => Promise<void> } = {}
): Promise<{ sent: number; dropped: number }> {
  const due = await db
    .select({
      id: taskReminder.id,
      taskId: taskReminder.taskId,
      userId: taskReminder.userId,
      projectId: task.projectId,
      ownerUserId: task.ownerUserId,
    })
    .from(taskReminder)
    .innerJoin(task, eq(task.id, taskReminder.taskId))
    .where(and(isNull(taskReminder.sentAt), lte(taskReminder.remindAt, now), eq(taskReminder.kind, 'custom')))
    .orderBy(asc(taskReminder.remindAt))
    .limit(SWEEP_LIMIT)

  let sent = 0
  let dropped = 0
  for (const scanned of due) {
    try {
      await options.beforeClaim?.()
      const outcome = await db.transaction(async (tx) => {
        await lockTaskSpaces(tx, [
          scanned.projectId ? projectSpace(scanned.projectId) : personalSpace(scanned.ownerUserId!),
        ])
        const [reminder] = await tx
          .select({ id: taskReminder.id })
          .from(taskReminder)
          .where(and(eq(taskReminder.id, scanned.id), isNull(taskReminder.sentAt)))
          .for('update')
        if (!reminder) return null
        const [live] = await tx
          .select({
            projectId: task.projectId,
            ownerUserId: task.ownerUserId,
            number: task.number,
            title: task.title,
            status: task.status,
            deletedAt: task.deletedAt,
            key: taskProjectSettings.key,
            projectSettings: project.settings,
          })
          .from(task)
          .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
          .leftJoin(project, eq(project.id, task.projectId))
          .where(eq(task.id, scanned.taskId))
        // Moved to another space since the scan: the lock held is not that space's; try again next run.
        if (live && (live.projectId !== scanned.projectId || live.ownerUserId !== scanned.ownerUserId)) return null

        const [recipient] = await tx.select({ settings: user.settings }).from(user).where(eq(user.id, scanned.userId))
        let deliver = Boolean(live && !live.deletedAt && live.status !== 'done' && recipient)
        if (deliver && live!.projectId) {
          deliver =
            isModuleEnabled(live!.projectSettings as Record<string, unknown> | null, 'tasksEnabled') &&
            (await hasProjectAccess(live!.projectId, scanned.userId, tx))
        } else if (deliver) {
          deliver = live!.ownerUserId === scanned.userId
        }
        await tx.update(taskReminder).set({ sentAt: now }).where(eq(taskReminder.id, scanned.id))
        if (!deliver || !prefersNotification(recipient?.settings ?? null, 'task_reminder')) return 'dropped' as const

        const key = formatTaskKey(live!.projectId ? (live!.key ?? '') : PERSONAL_TASK_KEY, live!.number)
        const params: CreateNotificationParams = {
          userId: scanned.userId,
          type: 'task_reminder',
          title: `Reminder: ${key}`,
          body: live!.title,
          link: live!.projectId ? `/tasks/${key}?project=${encodeURIComponent(live!.projectId)}` : `/tasks/${key}`,
          projectId: live!.projectId ?? undefined,
        }
        const inserted = await insertNotification(params, tx)
        if (!inserted) throw new Error('The notification was not stored')
        return { inserted, params }
      })
      if (outcome === 'dropped') dropped++
      else if (outcome) {
        announceNotification(outcome.inserted, outcome.params)
        sent++
      }
    } catch (error) {
      logger.error('Failed to send a task reminder', {
        reminderId: scanned.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { sent, dropped }
}
