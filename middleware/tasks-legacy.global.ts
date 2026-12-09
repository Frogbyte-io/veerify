import { loadActiveProject } from '~/lib/active-project'
import { legacyTasksLocation } from '~/lib/task-page'

/**
 * Old Tasks URLs (before Stage 11) open the one Tasks page with the matching view and filters: `/tasks/mine`,
 * `/tasks/personal`, and an old project board link (`/tasks?epic=…` in one project). See `legacyTasksLocation`.
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const paths = ['/tasks', '/tasks/', '/tasks/mine', '/tasks/mine/', '/tasks/personal', '/tasks/personal/']
  if (!paths.includes(to.path)) return
  // `/tasks/mine` and `/tasks/personal` would otherwise match the task page (`/tasks/[key]`): redirect them on the
  // server too, so the page is never rendered (and hydrated) as a task first.
  const quick = legacyTasksLocation(to.path, to.query, null)
  if (quick) return navigateTo(quick, { replace: true, redirectCode: 301 })
  if (import.meta.server) return
  // Only an old project board link needs the active project (the board it showed).
  if (to.path.startsWith('/tasks') && !to.query.view && !to.query.project && Object.keys(to.query).length) {
    const context = await loadActiveProject().catch(() => null)
    // In All projects the old `/tasks` was the All projects page.
    const activeProjectId = context?.scope === 'all' ? 'all' : (context?.project?.id ?? null)
    const location = legacyTasksLocation(to.path, to.query, activeProjectId)
    if (location) return navigateTo(location, { replace: true })
  }
})
