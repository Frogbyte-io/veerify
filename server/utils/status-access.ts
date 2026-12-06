// Imported explicitly rather than relying on Nuxt's auto-import, so this module can be unit tested.
import { createError, getRouterParam, type H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusMonitor } from '~/server/database/schema/status'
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

function notFound(message: string): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, message),
  })
}

/**
 * Authorizes a Status tool route for `:projectId`: signed in (cookie or personal API key), project access
 * (404 unknown, 403 no access) and the tool switched on (`project.settings.statusEnabled`, 403 otherwise).
 * Any project member reads; `admin: true` also requires project admin, for changing monitors.
 */
export async function requireStatusAccess(event: H3Event, options: { admin?: boolean } = {}) {
  const session = await requireAuth(event)
  const projectId = getRouterParam(event, 'projectId') ?? ''
  if (!projectId) notFound('Project not found')
  const { project, role } = await requireProjectRole(projectId, session.user.id)
  if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'statusEnabled')) {
    forbidden('Status is not enabled for this project')
  }
  if (options.admin && role !== 'admin') forbidden('Only project admins can change monitors')
  return { session, project, role, canManage: role === 'admin' }
}

/** The monitor named by `:monitorId`, inside the project. 404 otherwise. */
export async function requireStatusMonitor(event: H3Event, projectId: string) {
  const monitorId = getRouterParam(event, 'monitorId') ?? ''
  const [row] = monitorId
    ? await db
        .select()
        .from(statusMonitor)
        .where(and(eq(statusMonitor.id, monitorId), eq(statusMonitor.projectId, projectId)))
        .limit(1)
    : []
  if (!row) notFound('Monitor not found')
  return row
}
