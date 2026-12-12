// Imported explicitly rather than relying on Nuxt's auto-import, so routes using it can be unit tested.
import { createError, getRouterParam, type H3Event } from 'h3'
import { getTask } from '~/server/services/tasks/tasks'
import { createErrorResponse, ErrorCode } from './response'
import { requireTaskSpace, requireTasksAccess } from './task-access'

/**
 * `requireTasksAccess` plus the live task named by `:taskRef` (id or `KEY-N`) in that project;
 * 404 "Task not found" otherwise. For routes nested under a task.
 */
export async function loadRouteTask(event: H3Event) {
  const access = await requireTasksAccess(event)
  const task = await getTask(access.project.id, getRouterParam(event, 'taskRef') ?? '', access.session.user.id)
  if (!task) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  return { ...access, task }
}

/** `loadRouteTask` for routes that also serve personal tasks (`:projectId` = `personal`, see `requireTaskSpace`). */
export async function loadSpaceRouteTask(event: H3Event) {
  const access = await requireTaskSpace(event)
  const task = await getTask(access.space, getRouterParam(event, 'taskRef') ?? '', access.session.user.id)
  if (!task) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  return { ...access, task }
}
