// Imported explicitly rather than relying on Nuxt's auto-import, so this module can be unit tested.
import { createError, getRouterParam, type H3Event } from 'h3'
import { isModuleEnabled } from '~/lib/modules'
import { requireAuth } from './auth-middleware'
import { requireProjectRole } from './project-access'
import { createErrorResponse, ErrorCode } from './response'

export function ordersForbidden(message: string): never {
  throw createError({
    statusCode: 403,
    statusMessage: 'Forbidden',
    data: createErrorResponse(ErrorCode.FORBIDDEN, message),
  })
}

export function ordersNotFound(message: string): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, message),
  })
}

export function ordersInvalid(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Validation failed',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

export function ordersEnabled(settings: unknown): boolean {
  return isModuleEnabled(settings as Record<string, unknown> | null, 'ordersEnabled')
}

/**
 * Authorizes an Orders route for `:projectId`: signed in (cookie or personal API key), project access (404 unknown,
 * 403 no access) and the tool on (`project.settings.ordersEnabled`, 403 otherwise). Every project member reads and
 * writes items; `admin: true` also requires project admin (the project's defaults).
 */
export async function requireOrdersProject(event: H3Event, options: { admin?: boolean } = {}) {
  const session = await requireAuth(event)
  const projectId = getRouterParam(event, 'projectId') ?? ''
  if (!projectId) ordersNotFound('Project not found')
  const { project, role } = await requireProjectRole(projectId, session.user.id)
  if (!ordersEnabled(project.settings)) ordersForbidden('Orders is not enabled for this project')
  if (options.admin && role !== 'admin') ordersForbidden('Only project admins can change this')
  return { session, project, role }
}
