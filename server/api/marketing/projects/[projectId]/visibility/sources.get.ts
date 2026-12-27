/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/sources:
 *   get:
 *     tags: [Marketing]
 *     summary: The sources AI engines cite, and where competitors are named but you are not
 *     description: >
 *       Counts are answers: a source counts once per answer. `gaps` are the domains cited in answers that
 *       name a competitor and not the brand, ranked by answers times prompts (`score`), without your own and
 *       your competitors' sites. `domains` and `pages` list every source with its `type` (own, competitor, ugc,
 *       editorial, reference, other). `own` has your own cited pages, and the prompts whose answers cite a
 *       competitor's page instead. Lists hold at most 200 rows; `totals` has the full counts. Google Gemini names
 *       only the site, so its sources are in `domains` and not in `pages`. Same runs and filters as the summary.
 *     operationId: getVisibilitySources
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: tag
 *         description: Only prompts with this tag (ignoring case)
 *         schema: { type: string, maxLength: 40 }
 *       - in: query
 *         name: provider
 *         schema: { type: string, enum: [anthropic, openai, gemini, perplexity] }
 *       - in: query
 *         name: locale
 *         description: Only prompts in this language, e.g. `en`
 *         schema: { type: string }
 *       - in: query
 *         name: from
 *         description: A date (UTC) or an ISO date-time
 *         schema: { type: string }
 *       - in: query
 *         name: to
 *         description: A date (UTC, included) or an ISO date-time
 *         schema: { type: string }
 *     responses:
 *       200: { description: Sources; the lists are empty when no run has finished in that time }
 *       400: { description: A filter is not valid }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: Project or marketing site not found }
 */
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { visibilityFilterSchema } from '~/server/services/marketing/visibility/filters'
import { loadVisibilitySources } from '~/server/services/marketing/visibility/results'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  return createSuccessResponse(await loadVisibilitySources(site, validateQuery(event, visibilityFilterSchema)))
})
