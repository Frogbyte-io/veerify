/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/summary:
 *   get:
 *     tags: [Marketing]
 *     summary: AI visibility results of the latest finished run, or of a time range
 *     description: >
 *       Mention rate overall, per provider and per prompt x provider, average rank,
 *       share of voice, top cited domains and the mention-rate trend. Without `from` and `to`
 *       the results are those of the latest finished run and the trend covers the last
 *       12 finished runs. With them, the results add up every finished run started in that
 *       time (the newest 60; `truncated` is true when there were more). All filters combine.
 *       `options` lists the tags, languages and providers there are to filter on.
 *       Results come from provider APIs with web search and
 *       approximate, not replicate, the consumer apps.
 *     operationId: getVisibilitySummary
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: runId
 *         description: One run; `from` and `to` are ignored then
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
 *       200: { description: Summary; `run` is null when no run has finished in that time }
 *       400: { description: A filter is not valid }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: Run not found for this product }
 */
import { requireSiteRun, requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { visibilityFilterSchema } from '~/server/services/marketing/visibility/filters'
import { loadVisibilityResults } from '~/server/services/marketing/visibility/results'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const filters = validateQuery(event, visibilityFilterSchema)
  const { runId } = getQuery(event)
  const run = typeof runId === 'string' && runId ? await requireSiteRun(site.id, runId) : undefined

  return createSuccessResponse(await loadVisibilityResults(site.id, filters, run))
})
