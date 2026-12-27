/**
 * @openapi
 * /api/marketing/projects/{projectId}/recommendations:
 *   get:
 *     tags: [Marketing]
 *     summary: What to do next to be found more, ranked
 *     description: >
 *       Worked out from the data Marketing already has: AI visibility, the site audit, unanswered opportunities, the
 *       launch kit and Search Console. `open` is ranked by impact and how sure the data is; `thisWeek` holds the ids
 *       of the few to start with. A recommendation closes by itself when the data shows the problem is gone
 *       (`closedBy: data`). `impact` and `effort` are 1 (low) to 3 (high); `actionUrl` is a path in the dashboard.
 *       `evidence` was written by your own AI key when `reworded` is true, and only when `aiWording` is on.
 *     operationId: listMarketingRecommendations
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ open, thisWeek, snoozed, closed (latest 20), aiWording, canManage }" }
 *       403: { description: No access to this project, or Marketing is not enabled }
 *       404: { description: Project or marketing site not found }
 */
import {
  groupRecommendations,
  serializeRecommendation,
  syncRecommendations,
} from '~/server/services/marketing/recommendations/store'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { site, role } = await requireVisibilityRequest(event)
  const groups = groupRecommendations(await syncRecommendations(site))
  return createSuccessResponse({
    open: groups.active.map(serializeRecommendation),
    thisWeek: groups.week.map((row) => row.id),
    snoozed: groups.snoozed.map(serializeRecommendation),
    closed: groups.closed.map(serializeRecommendation),
    aiWording: site.aiRecommendations,
    canManage: role === 'admin',
  })
})
