/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/runs:
 *   get:
 *     tags: [Marketing]
 *     summary: List the 20 most recent AI visibility runs with progress counts
 *     operationId: listVisibilityRuns
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: from
 *         description: Only runs started from this date (UTC) or ISO date-time
 *         schema: { type: string }
 *       - in: query
 *         name: to
 *         description: Only runs started up to this date (UTC, included) or ISO date-time
 *         schema: { type: string }
 *     responses:
 *       200: { description: Recent runs }
 *       400: { description: A date is not valid }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: Project or marketing site not found }
 */
import { and, desc, eq, gte, lte } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { aiVisibilityRun } from '~/server/database/schema/marketing'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { visibilityFilterSchema } from '~/server/services/marketing/visibility/filters'
import { EMPTY_PROGRESS, getRunProgress } from '~/server/services/marketing/visibility/progress'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)

  const { from, to } = validateQuery(event, visibilityFilterSchema)

  const runs = await db
    .select()
    .from(aiVisibilityRun)
    .where(
      and(
        eq(aiVisibilityRun.siteId, site.id),
        from ? gte(aiVisibilityRun.createdAt, from) : undefined,
        to ? lte(aiVisibilityRun.createdAt, to) : undefined
      )
    )
    .orderBy(desc(aiVisibilityRun.createdAt), desc(aiVisibilityRun.id))
    .limit(20)

  const progress = await getRunProgress(runs.map((run) => run.id))
  return createSuccessResponse({
    runs: runs.map((run) => ({ ...run, progress: progress[run.id] ?? EMPTY_PROGRESS })),
  })
})
