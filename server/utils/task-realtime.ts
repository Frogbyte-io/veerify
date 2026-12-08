import { mentionsToPlainText } from '~/lib/task-mentions'
import { notifyUser } from '~/server/utils/notifications'
import { createLogger } from '~/server/utils/logger'
import { filterProjectAccess } from '~/server/utils/project-access'
import { projectChannel, publishRealtime, userChannel } from '~/server/services/realtime'
import { toSpace, type SpaceRef } from '~/server/services/tasks/space'
import type { TaskDto } from '~/server/services/tasks/tasks'

const logger = createLogger('tasks')

/** Tells newly added assignees (except whoever assigned them) about the task. Never throws. */
export async function notifyTaskAssigned(params: {
  task: Pick<TaskDto, 'key' | 'title'>
  projectId: string
  assigneeIds: string[]
  actor: { id: string; name: string }
}): Promise<void> {
  const { task, projectId, actor } = params
  for (const userId of params.assigneeIds) {
    if (userId === actor.id) continue
    try {
      await notifyUser(userId, {
        type: 'task_assigned',
        title: `${actor.name} assigned you ${task.key}`,
        body: task.title,
        link: `/tasks/${task.key}`,
        projectId,
        actorUserId: actor.id,
        actorName: actor.name,
      })
    } catch (error) {
      logger.error('Failed to notify task assignee', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

const EXCERPT_LENGTH = 200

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
  const text = mentionsToPlainText(params.excerpt).trim()
  const body = text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH - 1)}…` : text
  let recipients: string[]
  try {
    recipients = await filterProjectAccess(
      projectId,
      params.userIds.filter((id) => id !== actor.id)
    )
  } catch (error) {
    logger.error('Failed to check access of mentioned users', {
      projectId,
      error: error instanceof Error ? error.message : String(error),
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
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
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
