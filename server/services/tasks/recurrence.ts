import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { user } from '~/server/database/schema/auth'
import { task, taskAssignee, taskFollower, taskProjectSettings, type TaskRow } from '~/server/database/schema/tasks'
import { anchorRecurrence, nextOccurrenceDates, parseRecurrence } from '~/lib/task-recurrence'
import { todayInZone } from '~/lib/task-timeline'
import { formatTaskKey, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { recordTaskActivity } from './activity'
import { copyChecklistForOccurrence } from './checklist'
import { allocatePersonalTaskNumber, allocateTaskNumber, type Tx } from './counter'
import { addTaskFollowers } from './followers'
import { copyTaskImagesForOccurrence } from './images'
import { copyTaskLabels } from './labels'
import { restoreTaskMentions } from './mentions'
import { reminderSettings } from './reminders'

/** The completing user's calendar date, in their reminder timezone (UTC when none is recorded). */
async function completionDate(tx: Tx, actorUserId: string | null): Promise<string> {
  if (!actorUserId) return todayInZone('UTC')
  const [row] = await tx.select({ settings: user.settings }).from(user).where(eq(user.id, actorUserId))
  return todayInZone(reminderSettings(row?.settings ?? null).timeZone)
}

/**
 * Creates the next occurrence of a recurring task that was just completed, inside the completing transaction (which
 * holds the task's space lock). It copies the space, type, priority, title, description, epic, assignees, labels,
 * followers, the checklist (every item open) and the rule, starts in Todo at `position`, and links back through
 * `previous_task_id`. A task gets at most one next occurrence, ever: an existing one (also a deleted one) means nothing
 * happens, and the unique index on `previous_task_id` backs that up against any write that does not hold the lock.
 * Returns the new row, or null.
 */
export async function createNextOccurrence(
  tx: Tx,
  completed: TaskRow,
  options: { actorUserId: string | null; position: number }
): Promise<TaskRow | null> {
  const rule = parseRecurrence(completed.recurrence)
  if (!rule) return null
  const [existing] = await tx.select({ id: task.id }).from(task).where(eq(task.previousTaskId, completed.id))
  if (existing) return null

  const dates = nextOccurrenceDates(rule, completed, await completionDate(tx, options.actorUserId))
  const number = completed.projectId
    ? await allocateTaskNumber(tx, completed.projectId)
    : await allocatePersonalTaskNumber(tx, completed.ownerUserId!)
  const [created] = await tx
    .insert(task)
    .values({
      id: randomUUID(),
      projectId: completed.projectId,
      ownerUserId: completed.ownerUserId,
      number,
      epicId: completed.epicId,
      // Stage 12G: the area chosen on the task itself repeats with it.
      areaId: completed.areaId,
      type: completed.type,
      status: 'todo',
      priority: completed.priority,
      title: completed.title,
      description: completed.description,
      position: options.position,
      startDate: dates.startDate,
      dueDate: dates.dueDate,
      // The anchor day carries over while the series has a due date; one made or cleared without one takes the new date.
      recurrence: rule.monthDay && completed.dueDate ? rule : anchorRecurrence(rule, dates.dueDate),
      previousTaskId: completed.id,
      createdByUserId: options.actorUserId,
    })
    .onConflictDoNothing({ target: task.previousTaskId })
    .returning()
  if (!created) return null
  // Its description's images get rows of their own, so their access follows this occurrence.
  const description = await copyTaskImagesForOccurrence(tx, completed.id, created.id, created.description)
  if (description !== created.description) {
    await tx.update(task).set({ description }).where(eq(task.id, created.id))
    created.description = description
  }

  const assignees = await tx
    .select({ userId: taskAssignee.userId })
    .from(taskAssignee)
    .where(eq(taskAssignee.taskId, completed.id))
  if (assignees.length) {
    await tx.insert(taskAssignee).values(assignees.map((row) => ({ taskId: created.id, userId: row.userId })))
  }
  await copyTaskLabels(tx, completed.id, created.id)
  // The same checklist, every item open again (Stage 12B).
  await copyChecklistForOccurrence(tx, completed.id, created.id)
  const followers = await tx
    .select({ userId: taskFollower.userId })
    .from(taskFollower)
    .where(eq(taskFollower.taskId, completed.id))
  await addTaskFollowers(
    tx,
    created.id,
    followers.map((row) => row.userId)
  )
  // Mentions in the copied description are not new: stored without notifying anyone again (for people who can open it).
  if (completed.projectId) await restoreTaskMentions(tx, created.id, completed.projectId, { onlyWithAccess: true })

  const [settings] = completed.projectId
    ? await tx
        .select({ key: taskProjectSettings.key })
        .from(taskProjectSettings)
        .where(eq(taskProjectSettings.projectId, completed.projectId))
    : [{ key: PERSONAL_TASK_KEY }]
  await recordTaskActivity(tx, created.id, options.actorUserId, [
    { kind: 'created', data: { from: formatTaskKey(settings?.key ?? '', completed.number) } },
  ])
  return created
}
