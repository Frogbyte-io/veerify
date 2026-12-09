// Imported explicitly rather than relying on Nuxt's auto-import, so this module can be unit tested.
import { createError, type H3Event } from 'h3'
import { isModuleEnabled } from '~/lib/modules'
import type { TaskViewScope } from '~/lib/task-views'
import type { TaskViewTarget } from '~/server/services/tasks/views'
import { requireAuth } from './auth-middleware'
import { requireProjectRole } from './project-access'
import { requireAuthWithOrganization } from './project-context'
import { createErrorResponse, ErrorCode } from './response'

/**
 * Authorizes the tab set a view request names. A project's views: signed in, project access (404 unknown, 403 no
 * access) and Tasks on. All projects and My tasks views: the caller's active workspace (409 without one).
 */
export async function requireTaskViewTarget(
  event: H3Event,
  input: { scope: TaskViewScope; projectId?: string }
): Promise<{ userId: string; target: TaskViewTarget }> {
  if (input.scope === 'project') {
    const session = await requireAuth(event)
    const { project } = await requireProjectRole(input.projectId ?? '', session.user.id, { allowWorkspace: true })
    if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
        data: createErrorResponse(ErrorCode.FORBIDDEN, 'Tasks is not enabled for this project'),
      })
    }
    return { userId: session.user.id, target: { project } }
  }
  const { session, organizationId } = await requireAuthWithOrganization(event)
  return { userId: session.user.id, target: { organizationId, scope: input.scope } }
}
