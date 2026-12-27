/**
 * @openapi
 * /api/marketing/projects/{projectId}/recommendations/settings:
 *   put:
 *     tags: [Marketing]
 *     summary: Turn AI wording of recommendations on or off
 *     description: >
 *       Off by default. When on, the workspace's own AI key rewords the evidence of this week's recommendations, now and
 *       before the Monday email, within its monthly budget. The recommendations and their order never depend on it.
 *     operationId: updateMarketingRecommendationSettings
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [aiWording]
 *             properties:
 *               aiWording: { type: boolean }
 *     responses:
 *       200: { description: "{ aiWording }" }
 *       403: { description: Project admin required, or Marketing is not enabled }
 *       404: { description: Project or marketing site not found }
 *       409: { description: "No usable AI key, or its budget is reached; the setting stays off" }
 *       429: { description: Too many attempts }
 *       502: { description: The AI provider failed; the setting stays off }
 */
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { marketingSite } from '~/server/database/schema/marketing'
import { rewordRecommendations } from '~/server/services/marketing/recommendations/rewrite'
import { groupRecommendations, syncRecommendations } from '~/server/services/marketing/recommendations/store'
import { requireVisibilitySite } from '~/server/services/marketing/visibility/access'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireMarketingAdmin } from '~/server/utils/marketing-access'
import { dayStamp, requireDbLimit } from '~/server/utils/marketing-db-limit'
import { requireRouteParam } from '~/server/utils/marketing-site'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const DAILY_LIMIT = 10

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const projectId = requireRouteParam(event, 'projectId')
  const { organizationId } = await requireMarketingAdmin(projectId, session.user.id)
  const { site } = await requireVisibilitySite(projectId, session.user.id)
  const { aiWording } = await validateBody(event, z.object({ aiWording: z.boolean() }))

  // Reworded before the switch is stored: without a key or budget it stays off, with the reason
  if (aiWording && !site.aiRecommendations) {
    await requireDbLimit(
      organizationId,
      `ratelimit:recommendations:${projectId}:${dayStamp()}`,
      DAILY_LIMIT,
      'AI wording was turned on many times today. Try again tomorrow'
    )
    await rewordRecommendations(organizationId, groupRecommendations(await syncRecommendations(site)).week)
  }
  await db.update(marketingSite).set({ aiRecommendations: aiWording }).where(eq(marketingSite.id, site.id))
  return createSuccessResponse({ aiWording })
})
