import type { H3Event } from 'h3'
import { getEpicRef } from '~/server/services/tasks/epics'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

/** The route's epic (`:epicRef`, id or key: its id, key and title) in a project the caller can open with Tasks on; 404 otherwise. */
export async function loadRouteEpic(event: H3Event) {
  const access = await requireTasksAccess(event)
  const epic = await getEpicRef(access.project.id, getRouterParam(event, 'epicRef') ?? '')
  if (!epic) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Epic not found'),
    })
  }
  return { ...access, epic }
}
