import { TASK_STATUS_LABELS } from '~/lib/tasks'
import { mentionsToPlainText } from '~/lib/task-mentions'
import { notifyUser } from '~/server/utils/notifications'
import { createLogger } from '~/server/utils/logger'
import { safeErrorFields } from '~/server/utils/safe-error'
import { filterProjectAccess } from '~/server/utils/project-access'
import { notifyProjectMemberLocked } from '~/server/services/tasks/locked-notification'
import { projectChannel, publishRealtime, userChannel } from '~/server/services/realtime'
import { followersToNotify, mayNotifyAboutTask } from '~/server/services/tasks/followers'
import { toSpace, type SpaceRef } from '~/server/services/tasks/space'
import type { TaskDto } from '~/server/services/tasks/tasks'

const logger = createLogger('tasks')

/** Tells newly added assignees (except whoever assigned them) about the task. Never throws. */
export async function notifyTaskAssigned(params: {
  task: Pick<TaskDto, 'key' | 'title'> & { id?: string }
  projectId: string
  assigneeIds: string[]
  actor: { id: string; name: string }
}): Promise<void> {
  const { task, projectId, actor } = params
  for (const userId of params.assigneeIds) {
    if (userId === actor.id) continue
    try {
      // Stored only while they can still open the project, decided on locked rows in the same transaction.
      await notifyProjectMemberLocked(
        projectId,
        {
          userId,
          type: 'task_assigned',
          title: `${actor.name} assigned you ${task.key}`,
          body: task.title,
          link: `/tasks/${task.key}`,
          projectId,
          actorUserId: actor.id,
          actorName: actor.name,
        },
        { taskId: task.id }
      )
    } catch (error) {
      logger.error('Failed to notify task assignee', {
        userId,
        ...safeErrorFields(error),
      })
    }
  }
}

const EXCERPT_LENGTH = 200

/** Plain text of a description or comment, cut to 200 characters. */
function excerptOf(markdown: string): string {
  const text = mentionsToPlainText(markdown).trim()
  return text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH - 1)}…` : text
}

/**
 * Tells people newly mentioned in a description or comment (except whoever wrote it). Access is checked
 * again right before sending, so someone who lost access after the save is skipped. Never throws.
 */
export async function notifyTaskMentioned(params: {
  task: Pick<TaskDto, 'key' | 'title'>
  projectId: string
  userIds: string[]
  actor: { id: string; name: string }
  excerpt: string
}): Promise<void> {
  const { task, projectId, actor } = params
  const body = excerptOf(params.excerpt)
  let recipients: string[]
  try {
    recipients = await filterProjectAccess(
      projectId,
      params.userIds.filter((id) => id !== actor.id)
    )
  } catch (error) {
    logger.error('Failed to check access of mentioned users', {
      projectId,
      ...safeErrorFields(error),
    })
    return
  }
  for (const userId of recipients) {
    try {
      await notifyUser(userId, {
        type: 'task_mention',
        title: `${actor.name} mentioned you in ${task.key}`,
        body: body || task.title,
        link: `/tasks/${task.key}`,
        projectId,
        actorUserId: actor.id,
        actorName: actor.name,
      })
    } catch (error) {
      logger.error('Failed to notify mentioned user', {
        userId,
        ...safeErrorFields(error),
      })
    }
  }
}

/**
 * Stage 12J: tells people about a comment on an epic. Mentioned people get `task_mention`; the epic's lead, creator
 * and earlier commenters (`audience`) get `task_activity`. Never the actor, nobody twice, and only people who can open
 * the project now (checked right before sending). Never throws.
 */
export async function notifyEpicComment(params: {
  epic: { key: string; title: string }
  projectId: string
  actor: { id: string; name: string }
  body: string
  mentionedUserIds: string[]
  audience: string[]
}): Promise<void> {
  const { epic, projectId, actor } = params
  const link = `/tasks/epics/${epic.key}?project=${encodeURIComponent(projectId)}`
  const body = excerptOf(params.body) || epic.title
  const mentioned = [...new Set(params.mentionedUserIds)].filter((id) => id !== actor.id)
  const others = [...new Set(params.audience)].filter((id) => id !== actor.id && !mentioned.includes(id))
  let allowed: Set<string>
  try {
    allowed = new Set(await filterProjectAccess(projectId, [...mentioned, ...others]))
  } catch (error) {
    logger.error('Failed to check access for an epic comment', { projectId, ...safeErrorFields(error) })
    return
  }
  const send = async (userId: string, type: 'task_mention' | 'task_activity', title: string) => {
    if (!allowed.has(userId)) return
    try {
      await notifyUser(userId, { type, title, body, link, projectId, actorUserId: actor.id, actorName: actor.name })
    } catch (error) {
      logger.error('Failed to notify about an epic comment', { userId, ...safeErrorFields(error) })
    }
  }
  for (const userId of mentioned) await send(userId, 'task_mention', `${actor.name} mentioned you in ${epic.key}`)
  for (const userId of others) await send(userId, 'task_activity', `${actor.name} commented on ${epic.key}`)
}

/** What happened to a followed task, as its notification says it. */
export type TaskFollowEvent =
  | { kind: 'status'; statusLabel: string }
  | { kind: 'comment'; body: string }
  | { kind: 'assignees' }

/**
 * Tells the followers of a project task about a change: never the actor, nobody in `exclude` (people who got
 * `task_assigned` or `task_mention` for the same write) and only while the task is still in the project with Tasks
 * on and the follower can open it.
 * Never throws.
 */
export async function notifyTaskFollowers(params: {
  task: Pick<TaskDto, 'id' | 'key' | 'title'>
  projectId: string
  actor: { id: string; name: string }
  event: TaskFollowEvent
  exclude?: string[]
}): Promise<void> {
  const { task, projectId, actor, event } = params
  try {
    const recipients = await followersToNotify({ taskId: task.id, exclude: [actor.id, ...(params.exclude ?? [])] })
    const title =
      event.kind === 'status'
        ? `${actor.name} moved ${task.key} to ${event.statusLabel}`
        : event.kind === 'comment'
          ? `${actor.name} commented on ${task.key}`
          : `${actor.name} changed the assignees of ${task.key}`
    const body = (event.kind === 'comment' && excerptOf(event.body)) || task.title
    for (const userId of recipients) {
      try {
        // Right before each one: the task may have left the project, Tasks may be off, access may be gone.
        if (!(await mayNotifyAboutTask(task.id, projectId, userId))) continue
        await notifyUser(userId, {
          type: 'task_activity',
          title,
          body,
          link: `/tasks/${task.key}?project=${encodeURIComponent(projectId)}`,
          projectId,
          actorUserId: actor.id,
          actorName: actor.name,
        })
      } catch (error) {
        logger.error('Failed to notify task follower', {
          userId,
          ...safeErrorFields(error),
        })
      }
    }
  } catch (error) {
    logger.error('Failed to notify task followers', {
      taskId: task.id,
      ...safeErrorFields(error),
    })
  }
}

/**
 * The notifications of a project task update made by a bulk change (the same sequence the PATCH route runs inline): newly added assignees, people newly
 * mentioned in the description, and followers about status and assignee changes (minus those just told more
 * specifically). Never throws.
 */
export async function notifyAfterTaskUpdate(params: {
  task: TaskDto
  projectId: string
  actor: { id: string; name: string }
  addedAssigneeIds: string[]
  mentionedUserIds: string[]
  changed: { status: boolean; assignees: boolean }
}): Promise<void> {
  const { task, projectId, actor, addedAssigneeIds, mentionedUserIds, changed } = params
  if (addedAssigneeIds.length) await notifyTaskAssigned({ task, projectId, assigneeIds: addedAssigneeIds, actor })
  if (mentionedUserIds.length) {
    await notifyTaskMentioned({ task, projectId, userIds: mentionedUserIds, actor, excerpt: task.description })
  }
  const follow = { task, projectId, actor, exclude: [...addedAssigneeIds, ...mentionedUserIds] }
  if (changed.status) {
    await notifyTaskFollowers({ ...follow, event: { kind: 'status', statusLabel: TASK_STATUS_LABELS[task.status] } })
  }
  if (changed.assignees) await notifyTaskFollowers({ ...follow, event: { kind: 'assignees' } })
}

/** Tells open boards of the space to refetch: the project's channel, or the owner's own channel for personal tasks. */
export async function publishTasksChanged(ref: SpaceRef): Promise<void> {
  const space = toSpace(ref)
  if (space.kind === 'project') {
    await publishRealtime(projectChannel(space.projectId), { type: 'tasks.changed', projectId: space.projectId })
  } else {
    await publishRealtime(userChannel(space.userId), { type: 'tasks.changed', userId: space.userId })
  }
}

/**
 * Tells open Plan suggestions panels of the project to read their proposals again (Stage 12I, #289): a proposal was
 * added, applied or dismissed. Only the project id travels; the panel refetches through the authorized route.
 */
export async function publishPlanChanged(projectId: string): Promise<void> {
  await publishRealtime(projectChannel(projectId), { type: 'plan.changed', projectId })
}
