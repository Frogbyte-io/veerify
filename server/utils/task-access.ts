// Imported explicitly rather than relying on Nuxt's auto-import, so this module can be unit tested.
import { createError, getRouterParam, type H3Event } from 'h3'
import { isModuleEnabled } from '~/lib/modules'
import { requireAuth } from './auth-middleware'
import { requireProjectRole } from './project-access'
import { createErrorResponse, ErrorCode } from './response'

function forbidden(message: string): never {
  throw createError({
    statusCode: 403,
    statusMessage: 'Forbidden',
    data: createErrorResponse(ErrorCode.FORBIDDEN, message),
  })
}

/**
 * Authorizes a Tasks route for `:projectId`: signed in (cookie or personal API key), project access
 * (404 unknown, 403 no access) and the tool switched on (`project.settings.tasksEnabled`, 403 otherwise).
 * Any project member works with tasks; `admin: true` also requires project admin, for task settings.
 */
export async function requireTasksAccess(event: H3Event, options: { admin?: boolean } = {}) {
  const session = await requireAuth(event)
  const projectId = getRouterParam(event, 'projectId') ?? ''
  if (!projectId) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Project not found'),
    })
  }
  const { project, role } = await requireProjectRole(projectId, session.user.id)
  if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    forbidden('Tasks is not enabled for this project')
  }
  if (options.admin && role !== 'admin') forbidden('Only project admins can change task settings')
  return { session, project, role, canManage: role === 'admin' }
}
