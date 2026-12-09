import { createError, isError } from 'h3'
import { isModuleEnabled } from '~/lib/modules'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { createLogger } from '~/server/utils/logger'
import { getProjectById, resolveProjectRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { BulkTasksInput } from '~/server/utils/task-input'
import { notifyAfterTaskUpdate, publishTasksChanged } from '~/server/utils/task-realtime'
import { personalSpace, projectSpace, spaceLockKey, type TaskSpace } from './space'
import { restoreTask, softDeleteTask, updateTask, type TaskDto } from './tasks'

const logger = createLogger('tasks')

export type BulkItemError = { statusCode: number; code: string; message: string }

export type BulkItemResult =
  /** `updatedAt`: the task's write time after this change (for a delete, the deletion's), for an Undo to require. */
  | { projectId: string; taskId: string; ok: true; task: TaskDto | null; updatedAt: string }
  | { projectId: string; taskId: string; ok: false; error: BulkItemError }

type Actor = { id: string; name: string }

type ResolvedSpace = { space: TaskSpace; projectId: string | null }

function refuse(statusCode: number, code: string, message: string): never {
  const statusMessage = { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found' }[statusCode] ?? 'Error'
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message) })
}

/**
 * Where an item's task lives, checked for the actor the same way as the single-task routes: `personal` is always the
 * actor's own personal space; a project needs access (404 unknown, 403 none) and the Tasks tool on (403).
 */
async function resolveSpace(actorId: string, projectId: string): Promise<ResolvedSpace> {
  if (projectId === PERSONAL_SPACE) return { space: personalSpace(actorId), projectId: null }
  // `requireProjectRole`'s checks, with h3's createError imported (the service runs outside Nitro in tests).
  const project = await getProjectById(projectId)
  if (!project) refuse(404, ErrorCode.NOT_FOUND, 'Project not found')
  if (!(await resolveProjectRole(project, actorId)))
    refuse(403, ErrorCode.FORBIDDEN, 'You do not have access to this project')
  if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    refuse(403, ErrorCode.FORBIDDEN, 'Tasks is not enabled for this project')
  }
  return { space: projectSpace(project.id), projectId: project.id }
}

/** An item's failure as reported: the status and message of an HTTP error, else a logged 500. */
function itemError(error: unknown, item: { projectId: string; taskId: string }): BulkItemError {
  if (isError(error) && error.statusCode < 500) {
    const body = (error.data as { error?: { code?: string; message?: string } } | undefined)?.error
    return {
      statusCode: error.statusCode,
      code: body?.code ?? ErrorCode.VALIDATION_ERROR,
      message: body?.message ?? error.statusMessage ?? 'Request failed',
    }
  }
  logger.error('Bulk task change failed', {
    taskId: item.taskId,
    error: error instanceof Error ? error.message : String(error),
  })
  return { statusCode: 500, code: ErrorCode.INTERNAL_ERROR, message: 'Something went wrong' }
}

/**
 * Applies one action to many tasks, one task at a time: each item is authorized on its own and written in its own
 * transaction under its space lock by the single-task services, so activity, recurrence, followers and notifications
 * behave exactly as for one task. A failing item is reported and the rest still run. Boards of every space touched
 * hear `tasks.changed` once at the end.
 */
export async function runTaskBulk(actor: Actor, input: BulkTasksInput): Promise<BulkItemResult[]> {
  if (input.action === 'update') {
    // A full set of assignees only makes sense within one project; deltas are checked per task.
    const withAssignees = input.items.filter((item) => ({ ...input.patch, ...item.patch }).assigneeIds !== undefined)
    // The merged patch follows the single-task rules: a full set or deltas, and nobody both added and removed.
    const mixed = input.items.some((item) => {
      const merged = { ...input.patch, ...item.patch }
      const removed = new Set(merged.removeAssigneeIds ?? [])
      return (
        (merged.assigneeIds !== undefined &&
          (merged.addAssigneeIds !== undefined || merged.removeAssigneeIds !== undefined)) ||
        (merged.addAssigneeIds ?? []).some((id) => removed.has(id))
      )
    })
    if (mixed) {
      refuse(
        400,
        ErrorCode.VALIDATION_ERROR,
        'Send assigneeIds, or addAssigneeIds / removeAssigneeIds, never adding and removing the same person'
      )
    }
    const spaces = new Set(input.items.map((item) => item.projectId))
    if (withAssignees.length && (spaces.size > 1 || spaces.has(PERSONAL_SPACE))) {
      refuse(400, ErrorCode.VALIDATION_ERROR, 'Assignees can only be set on tasks of one project')
    }
  }

  const resolved = new Map<string, Promise<ResolvedSpace>>()
  const touched = new Map<string, TaskSpace>()
  const results: BulkItemResult[] = []
  for (const item of input.items) {
    const ref = { projectId: item.projectId, taskId: item.taskId }
    try {
      if (!resolved.has(item.projectId)) resolved.set(item.projectId, resolveSpace(actor.id, item.projectId))
      const { space, projectId } = await resolved.get(item.projectId)!
      let task: TaskDto | null = null
      let updatedAt: string
      const expectUpdatedAt = item.expectUpdatedAt
      if (input.action === 'delete') {
        updatedAt = (await softDeleteTask(space, item.taskId, actor.id)).updatedAt
      } else if (input.action === 'restore') {
        task = await restoreTask(space, item.taskId, actor.id, { expectUpdatedAt })
        updatedAt = task.updatedAt
      } else {
        const { position, ...patch } = { ...input.patch, ...item.patch }
        const updated = await updateTask(space, item.taskId, actor.id, patch, { position, expectUpdatedAt })
        task = updated.task
        updatedAt = task.updatedAt
        if (projectId) await notifyAfterTaskUpdate({ ...updated, projectId, actor })
      }
      touched.set(spaceLockKey(space), space)
      results.push({ ...ref, ok: true, task, updatedAt })
    } catch (error) {
      results.push({ ...ref, ok: false, error: itemError(error, ref) })
    }
  }
  for (const space of touched.values()) await publishTasksChanged(space)
  return results
}
