/**
 * Switching the active project (or All projects), shared by the project switcher and the command palette.
 *
 * One call sets it on the server, remembers the project as the workspace's last one, drops the cached
 * dashboard context and announces `veerify:active-project-changed` (the switcher, sidebar and open page
 * reload on it). The caller then leaves the current page when `pathAfterProjectSwitch` says so.
 */
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import { shouldLeaveRouteOnOrgSwitch } from '~/lib/org-switch'
import { isProjectOnlyRoute } from '~/lib/project-scope'

export const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'
const LAST_PROJECT_STORAGE_PREFIX = 'veerify:last-project:'

export function readLastProjectId(organizationId: string | null | undefined): string | null {
  if (!import.meta.client || !organizationId) return null
  try {
    return window.localStorage.getItem(`${LAST_PROJECT_STORAGE_PREFIX}${organizationId}`)
  } catch {
    return null
  }
}

export function writeLastProjectId(organizationId: string | null | undefined, projectId: string | null | undefined) {
  if (!import.meta.client || !organizationId || !projectId) return
  try {
    window.localStorage.setItem(`${LAST_PROJECT_STORAGE_PREFIX}${organizationId}`, projectId)
  } catch {
    // Storage unavailable (private mode / quota) — last-used is only a hint.
  }
}

export function announceActiveProjectChanged(projectId: string | null) {
  if (!import.meta.client) return
  window.dispatchEvent(new CustomEvent(ACTIVE_PROJECT_CHANGED_EVENT, { detail: { projectId } }))
}

type PostJson = (...args: [string, { method: 'POST'; body: Record<string, unknown> }]) => Promise<unknown>

/** `{ projectId, organizationId }` for one project, `'all'` for All projects. Throws when the server refuses. */
export async function switchActiveProject(
  target: { projectId: string; organizationId?: string | null } | 'all'
): Promise<void> {
  // Typed loosely: the generated route types for this endpoint are too deep for TS.
  const post = $fetch as unknown as PostJson
  if (target === 'all') {
    await post('/api/projects/active', { method: 'POST', body: { scope: 'all' } })
  } else {
    await post('/api/projects/active', { method: 'POST', body: { projectId: target.projectId } })
    writeLastProjectId(target.organizationId, target.projectId)
  }
  clearDashboardBootstrapCache()
  announceActiveProjectChanged(target === 'all' ? null : target.projectId)
}

/** Where to go after a switch: `/dashboard` when the open page belongs to the old project, else `null`. */
export function pathAfterProjectSwitch(path: string, target: 'all' | 'project'): string | null {
  if (shouldLeaveRouteOnOrgSwitch(path)) return '/dashboard'
  if (target === 'all' && isProjectOnlyRoute(path)) return '/dashboard'
  return null
}
