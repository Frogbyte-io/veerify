/**
 * The Waiting status (Stage 12A): a task waits with a reason until a date, then comes back to To do by itself and its
 * people are told. Run by the `tasks:due-reminders` job (every 5 minutes).
 */
import { and, eq, inArray, isNull, lte } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { task, taskAssignee, taskFollower, taskProjectSettings } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { todayInZone } from '~/lib/task-timeline'
import { formatTaskKey, positionBetween, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { createLogger } from '~/server/utils/logger'
import {
  announceNotification,
  insertNotification,
  prefersNotification,
  type CreateNotificationParams,
} from '~/server/utils/notifications'
import { filterProjectAccess } from '~/server/utils/project-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { recordTaskActivity } from './activity'
import { lockTaskSpaces, nextWriteTime, personalSpace, projectSpace, type TaskSpace } from './space'
import { lastPosition } from './tasks'
import { publishLinkedTaskSpaces } from './dependencies'

const logger = createLogger('tasks')

/** At most this many tasks come back per run; the rest follow on the next run. */
const WAKE_BATCH = 200

/**
 * Brings Waiting tasks whose back-on date has come (the UTC date: a waiting date belongs to no one person's day)
 * back to the end of To do, one task per transaction under its space lock (re-read there: a task changed or moved
 * since the scan is left alone). Tells its assignees (its followers while nobody is assigned; the owner of a personal
 * task) who can still open it and want due-date reminders.
 */
export async function runWaitingWake(now: Date = new Date()): Promise<{ woken: number }> {
  const today = todayInZone('UTC', now)
  const due = await db
    .select({ id: task.id, projectId: task.projectId, ownerUserId: task.ownerUserId })
    .from(task)
    .where(and(eq(task.status, 'waiting'), isNull(task.deletedAt), lte(task.waitingUntil, today)))
    .limit(WAKE_BATCH)
  let woken = 0
  for (const candidate of due) {
    try {
      const space: TaskSpace = candidate.projectId
        ? projectSpace(candidate.projectId)
        : personalSpace(candidate.ownerUserId!)
      const done = await db.transaction(async (tx) => {
        await lockTaskSpaces(tx, [space])
        const [row] = await tx
          .select({
            task,
            key: taskProjectSettings.key,
            projectSettings: project.settings,
          })
          .from(task)
          .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
          .leftJoin(project, eq(project.id, task.projectId))
          .where(eq(task.id, candidate.id))
        const live = row?.task
        if (
          !live ||
          live.deletedAt ||
          live.status !== 'waiting' ||
          !live.waitingUntil ||
          live.waitingUntil > today ||
          live.projectId !== candidate.projectId ||
          live.ownerUserId !== candidate.ownerUserId
        ) {
          return null
        }
        const position = positionBetween(await lastPosition(tx, space, 'todo'), null)
        await tx
          .update(task)
          .set({
            status: 'todo',
            position,
            waitingReason: null,
            waitingUntil: null,
            waitingSince: null,
            updatedAt: nextWriteTime(now),
          })
          .where(eq(task.id, live.id))
        await recordTaskActivity(tx, live.id, null, [
          { kind: 'status_changed', data: { from: 'waiting', to: 'todo', reason: 'waiting_back' } },
        ])

        // Who hears about it: assignees, else followers (project task); the owner (personal task).
        let recipients: string[]
        if (live.projectId) {
          if (!isModuleEnabled(row!.projectSettings as Record<string, unknown> | null, 'tasksEnabled')) recipients = []
          else {
            const assignees = await tx
              .select({ userId: taskAssignee.userId })
              .from(taskAssignee)
              .where(eq(taskAssignee.taskId, live.id))
            const people = assignees.length
              ? assignees
              : await tx
                  .select({ userId: taskFollower.userId })
                  .from(taskFollower)
                  .where(eq(taskFollower.taskId, live.id))
            recipients = await filterProjectAccess(
              live.projectId,
              people.map((p) => p.userId),
              tx
            )
          }
        } else recipients = [live.ownerUserId!]
        const settings = recipients.length
          ? await tx.select({ id: user.id, settings: user.settings }).from(user).where(inArray(user.id, recipients))
          : []
        const key = formatTaskKey(live.projectId ? (row!.key ?? '') : PERSONAL_TASK_KEY, live.number)
        const reason = live.waitingReason ? `Was waiting on: ${live.waitingReason}` : live.title
        const notifications = []
        for (const person of settings) {
          if (!prefersNotification(person.settings, 'task_waiting_back')) continue
          const params: CreateNotificationParams = {
            userId: person.id,
            type: 'task_waiting_back',
            title: `${key} is back from Waiting: ${live.title}`,
            body: reason,
            link: live.projectId ? `/tasks/${key}?project=${encodeURIComponent(live.projectId)}` : `/tasks/${key}`,
            projectId: live.projectId ?? undefined,
          }
          const inserted = await insertNotification(params, tx)
          if (inserted) notifications.push({ inserted, params })
        }
        return { notifications }
      })
      if (!done) continue
      woken++
      for (const { inserted, params } of done.notifications) announceNotification(inserted, params)
      await publishTasksChanged(space)
      await publishLinkedTaskSpaces(candidate.id)
    } catch (error) {
      logger.error('Failed to bring a task back from Waiting', {
        taskId: candidate.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { woken }
}
