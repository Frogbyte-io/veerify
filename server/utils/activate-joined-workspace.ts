/**
 * After someone joins a workspace (by email domain or invitation), make it the session's active workspace with its
 * first project they can open. The membership is already committed, so a failure here is logged and the join still
 * succeeds with `project: null`; the client then switches with POST /api/organizations/active before navigating.
 */
import type { AuthSession } from './auth-middleware'
import { contextTargetFor, setActiveOrganizationForSession } from './project-context'
import { toProjectSummary } from './project-summary'
import { createLogger } from './logger'

const log = createLogger('activate-joined-workspace')

export async function activateJoinedWorkspace(session: AuthSession, organizationId: string) {
  try {
    const activeProject = await setActiveOrganizationForSession({
      target: contextTargetFor(session),
      userId: session.user.id,
      organizationId,
    })
    return activeProject ? toProjectSummary(activeProject) : null
  } catch (error) {
    log.error('Joined a workspace but could not make it active', { organizationId, userId: session.user.id, error })
    return null
  }
}
