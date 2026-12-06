/**
 * @openapi
 * /api/status/combined:
 *   get:
 *     tags: [Status]
 *     summary: Status monitors across projects
 *     description: >
 *       Every monitor of every project in the caller's scope that has the Status tool on: the active project in
 *       single-project mode, every project they can open in All projects. Narrow it with `projects`
 *       (comma-separated project ids; an id outside the scope is 403). Each monitor has the same shape as in
 *       `GET /api/status/projects/{projectId}/monitors` plus its `projectId`; configs are redacted and
 *       `heartbeatUrl` hidden in projects the caller does not administer. `projects` lists the projects in view
 *       with `canManage` (project admin). `counts` is the number of monitors per project of the whole scope, for
 *       the filter chips. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listCombinedStatusMonitors
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: projects
 *         description: Comma-separated project ids to narrow the scope to
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ monitors, projects, counts, limits }`" }
 *       401: { description: Not authenticated }
 *       403: { description: A requested project is outside the caller's scope }
 *       409: { description: The caller can open no project }
 */
import { inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusMonitor } from '~/server/database/schema/status'
import { MAX_MONITORS_PER_PROJECT } from '~/server/services/status/config'
import { listMonitorSummariesForProjects } from '~/server/services/status/queries'
import { requireScopedProjects } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { isModuleEnabled } from '~/lib/modules'

export default defineEventHandler(async (event) => {
  const { projects, scopeProjects } = await requireScopedProjects(event, { module: 'statusEnabled' })
  const limits = { maxMonitors: MAX_MONITORS_PER_PROJECT }
  if (projects.length === 0) return createSuccessResponse({ monitors: [], projects: [], counts: {}, limits })

  const admin = new Set(projects.filter((p) => p.role === 'admin').map((p) => p.id))
  const countProjectIds = scopeProjects
    .filter((p) => isModuleEnabled(p.settings as Record<string, unknown> | null, 'statusEnabled'))
    .map((p) => p.id)
  const [monitors, countRows] = await Promise.all([
    listMonitorSummariesForProjects(
      projects.map((p) => p.id),
      admin
    ),
    // Chip counts cover the whole scope, not only the narrowed projects
    db
      .select({ projectId: statusMonitor.projectId, count: sql<number>`count(*)::int` })
      .from(statusMonitor)
      .where(inArray(statusMonitor.projectId, countProjectIds))
      .groupBy(statusMonitor.projectId),
  ])

  return createSuccessResponse({
    monitors,
    projects: projects.map((p) => ({ id: p.id, name: p.name, slug: p.slug, canManage: admin.has(p.id) })),
    counts: Object.fromEntries(countRows.map((row) => [row.projectId, row.count])),
    limits,
  })
})
