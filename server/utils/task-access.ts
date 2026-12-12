// Imported explicitly rather than relying on Nuxt's auto-import, so this module can be unit tested.
import { createError, getRouterParam, type H3Event } from 'h3'
import { isModuleEnabled } from '~/lib/modules'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { personalSpace, type SpaceRef } from '~/server/services/tasks/space'
import { requireAuth } from './auth-middleware'
import { requireProjectRole, type ProjectRow } from './project-access'
import { createErrorResponse, ErrorCode } from './response'
import { requireConversationAccess } from './support-access'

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
  return { session, ...(await requireTasksProjectAccess(session, projectId, options)) }
}

/**
 * The same rule for a project id that is not in the path (a body field, e.g. `POST /api/tasks/sort-suggestions`),
 * for a caller already authenticated with `requireAuth`.
 */
export async function requireTasksProjectAccess(
  session: Awaited<ReturnType<typeof requireAuth>>,
  projectId: string,
  options: { admin?: boolean } = {}
) {
  const { project, role } = await requireProjectRole(projectId, session.user.id, { allowWorkspace: true })
  if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    forbidden('Tasks is not enabled for this project')
  }
  if (options.admin && role !== 'admin') forbidden('Only project admins can change task settings')
  return { project, role, canManage: role === 'admin' }
}

/**
 * Like `requireTasksAccess`, but `:projectId` may also be `personal`: the caller's own personal space (never
 * anyone else's), where they manage everything. `space` is the project id for a project, so services take it as is.
 */
export async function requireTaskSpace(event: H3Event): Promise<{
  session: Awaited<ReturnType<typeof requireAuth>>
  space: SpaceRef
  project: ProjectRow | null
  canManage: boolean
}> {
  if (getRouterParam(event, 'projectId') === PERSONAL_SPACE) {
    const session = await requireAuth(event)
    return { session, space: personalSpace(session.user.id), project: null, canManage: true }
  }
  const { session, project, canManage } = await requireTasksAccess(event)
  return { session, space: project.id, project, canManage }
}

/**
 * An Inbox conversation a new task may link: the caller must open it (404/403, via its inbox), and a project task
 * (`projectId`, already checked for Tasks access) only links a conversation of that same project (400), so the
 * conversation's content only lands where the creator can open Tasks, or in their own personal tasks (`null`).
 */
export async function requireLinkableConversation(conversationId: string, userId: string, projectId: string | null) {
  const linked = await requireConversationAccess(conversationId, userId)
  if (projectId && linked.projectId !== projectId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'This conversation belongs to another project'),
    })
  }
  return linked
}
