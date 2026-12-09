// Imported explicitly rather than relying on Nuxt's auto-import, so routes using it can be unit tested.
import { createError } from 'h3'
import { isModuleEnabled } from '~/lib/modules'
import { requireProjectRole } from './project-access'
import { createErrorResponse, ErrorCode } from './response'

function refuse(statusCode: 400 | 403, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : 'Forbidden',
    data: createErrorResponse(statusCode === 400 ? ErrorCode.VALIDATION_ERROR : ErrorCode.FORBIDDEN, message),
  })
}

/**
 * The project a task moves into, as the caller may use it: they can open it (404 / 403 otherwise) and Tasks is on
 * there (403). With `sameWorkspaceAs` (a move between projects), it must be another project of that workspace (400).
 * The move checks all of this again inside its transaction.
 */
export async function requireMoveTarget(
  userId: string,
  projectId: string,
  sameWorkspaceAs?: { id: string; organizationId: string }
) {
  const { project } = await requireProjectRole(projectId, userId, { allowWorkspace: true })
  // Where first, then whether Tasks is on there: the same order (and answers) as the move's own checks.
  if (sameWorkspaceAs) {
    if (project.id === sameWorkspaceAs.id) refuse(400, 'The task is already in this project')
    if (project.organizationId !== sameWorkspaceAs.organizationId) {
      refuse(400, 'Tasks can only be moved between projects of the same workspace')
    }
  }
  if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    refuse(403, 'Tasks is not enabled for this project')
  }
  return project
}
