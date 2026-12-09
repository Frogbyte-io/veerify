import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, eq, isNull, ne } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { taskGithubIssue } from '~/server/database/schema/github'
import {
  task,
  taskAssignee,
  taskFeedbackLink,
  taskKeyRedirect,
  taskMention,
  taskReminder,
} from '~/server/database/schema/tasks'
import { formatTaskKey, PERSONAL_TASK_KEY, positionBetween, type TaskStatus } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { requireConversationAccess } from '~/server/utils/support-access'
import { recordTaskActivity } from './activity'
import { allocatePersonalTaskNumber, allocateTaskNumber, type Tx } from './counter'
import { addTaskFollowers, keepOnlyFollower } from './followers'
import { relabelForMove } from './labels'
import { restoreTaskMentions } from './mentions'
import { ensureTaskSettings } from './settings'
import { lockTaskSpaces, nextWriteTime, personalSpace, projectSpace, spaceColumns } from './space'
import { lastPosition, lockedTaskRow, spaceInfo, taskToDto, type TaskDto } from './tasks'

function fail(statusCode: 403 | 409, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 403 ? 'Forbidden' : 'Conflict',
    data: createErrorResponse(statusCode === 403 ? ErrorCode.FORBIDDEN : ErrorCode.CONFLICT, message),
  })
}

/**
 * Whether the task is linked to a GitHub issue (in any state, broken too), which keeps it out of personal space
 * (personal tasks never sync).
 */
export async function taskHasGithubLink(tx: Tx, taskId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: taskGithubIssue.id })
    .from(taskGithubIssue)
    .where(eq(taskGithubIssue.taskId, taskId))
    .limit(1)
  return Boolean(row)
}

/** Whether `userId` can open the conversation and it belongs to `projectId`. */
async function mayLinkConversation(tx: Tx, conversationId: string, userId: string, projectId: string) {
  try {
    const linked = await requireConversationAccess(conversationId, userId, tx)
    return linked.projectId === projectId && !linked.deletedAt
  } catch (err) {
    // Only "cannot open it" clears the link; anything else (a database error) fails the move.
    const statusCode = (err as { statusCode?: number } | null)?.statusCode
    if (statusCode === 403 || statusCode === 404) return false
    throw err
  }
}

/**
 * Moves the owner's personal task into a project: it takes the project's next key and the end of its status
 * column, and keeps its comments, links, activity, status, priority, type and description. The old `ME-n`
 * redirects. The caller must have checked that the owner can open `target` and that Tasks is on there.
 */
export async function transferToProject(
  ownerUserId: string,
  taskId: string,
  target: { id: string; organizationId: string; name: string }
): Promise<TaskDto> {
  const from = personalSpace(ownerUserId)
  const to = projectSpace(target.id)
  const settings = await ensureTaskSettings(target)
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [from, to])
    const existing = await lockedTaskRow(tx, from, taskId)
    const number = await allocateTaskNumber(tx, target.id)
    const position = positionBetween(await lastPosition(tx, to, existing.status as TaskStatus), null)
    // An Inbox link follows the project rule of new tasks: only a conversation of the target project the mover
    // can open stays linked; anything else is cleared, so its content does not reach the project through the link.
    const keepLink =
      !existing.inboxConversationId ||
      (await mayLinkConversation(tx, existing.inboxConversationId, ownerUserId, target.id))
    const [updated] = await tx
      .update(task)
      .set({
        ...spaceColumns(to),
        number,
        position,
        ...(keepLink ? {} : { inboxConversationId: null }),
        updatedAt: nextWriteTime(),
      })
      .where(eq(task.id, taskId))
      .returning()
    await tx.insert(taskKeyRedirect).values({ id: randomUUID(), taskId, ownerUserId, number: existing.number })
    if (!keepLink) await recordTaskActivity(tx, taskId, ownerUserId, [{ kind: 'inbox_unlinked', data: {} }])
    await restoreTaskMentions(tx, taskId, target.id)
    // Personal tasks carry no labels today; any would follow by name like a move between projects.
    const labels = await relabelForMove(tx, taskId, target.id)
    // The owner keeps following it in the project (tasks made before following existed have no row yet).
    await addTaskFollowers(tx, taskId, [ownerUserId])
    await recordTaskActivity(tx, taskId, ownerUserId, [
      {
        kind: 'moved_to_project',
        data: {
          from: formatTaskKey(PERSONAL_TASK_KEY, existing.number),
          to: formatTaskKey(settings.key, number),
          projectId: target.id,
          ...(labels.dropped.length ? { droppedLabels: labels.dropped } : {}),
        },
      },
    ])
    return updated!
  })
  return taskToDto(to, row)
}

/**
 * Moves a project task into the actor's personal space. Only its creator or a project admin may, and not while
 * it is linked to GitHub. Assignees, epic, feedback links, labels and mentions are cleared; comments, including
 * other people's, stay. The old project key then redirects for the new owner only.
 */
export async function transferToPersonal(
  projectId: string,
  taskId: string,
  actor: { id: string; canManage: boolean }
): Promise<TaskDto> {
  const from = projectSpace(projectId)
  const to = personalSpace(actor.id)
  const fromKey = (await spaceInfo(from))?.key ?? ''
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [from, to])
    const existing = await lockedTaskRow(tx, from, taskId)
    if (existing.createdByUserId !== actor.id && !actor.canManage) {
      fail(403, 'Only the creator of the task or a project admin can move it to personal tasks')
    }
    if (await taskHasGithubLink(tx, taskId)) fail(409, 'Unlink the GitHub issue first')
    const number = await allocatePersonalTaskNumber(tx, actor.id)
    const position = positionBetween(await lastPosition(tx, to, existing.status as TaskStatus), null)
    await tx.delete(taskAssignee).where(eq(taskAssignee.taskId, taskId))
    await tx.delete(taskFeedbackLink).where(eq(taskFeedbackLink.taskId, taskId))
    await tx.delete(taskMention).where(eq(taskMention.taskId, taskId))
    await keepOnlyFollower(tx, taskId, actor.id)
    // Personal tasks have no labels.
    const labels = await relabelForMove(tx, taskId, null)
    // Other people's reminders could never be sent any more.
    await tx
      .delete(taskReminder)
      .where(and(eq(taskReminder.taskId, taskId), ne(taskReminder.userId, actor.id), isNull(taskReminder.sentAt)))
    const [updated] = await tx
      .update(task)
      .set({ ...spaceColumns(to), number, position, epicId: null, updatedAt: nextWriteTime() })
      .where(eq(task.id, taskId))
      .returning()
    await tx.insert(taskKeyRedirect).values({ id: randomUUID(), taskId, projectId, number: existing.number })
    await recordTaskActivity(tx, taskId, actor.id, [
      {
        kind: 'moved_to_personal',
        data: {
          from: formatTaskKey(fromKey, existing.number),
          to: formatTaskKey(PERSONAL_TASK_KEY, number),
          ...(labels.dropped.length ? { droppedLabels: labels.dropped } : {}),
        },
      },
    ])
    return updated!
  })
  return taskToDto(to, row)
}
