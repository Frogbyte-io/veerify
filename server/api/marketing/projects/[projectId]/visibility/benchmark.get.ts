/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/benchmark:
 *   get:
 *     tags: [Marketing]
 *     summary: AI visibility of the brand next to its competitors
 *     description: >
 *       One row for the brand and each tracked competitor: `visibility` (share of answers naming it, 0 to 1),
 *       `position` (average place among recommended products), `shareOfVoice` (share of all mentions, 0 to 1) and
 *       `sentiment` (0 to 100), with the `change` against the previous period. Without `from` and `to` that is the
 *       latest finished run against the one before; with `from`, the time range against one of the same length just
 *       before. A figure that was not measured is null.
 *     operationId: getVisibilityBenchmark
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
 *       200: { description: AI visibility of the brand next to its competitors }
 *       400: { description: A filter is not valid }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: No marketing site is set up }
 */
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { visibilityFilterSchema } from '~/server/services/marketing/visibility/filters'
import { loadVisibilityBenchmark } from '~/server/services/marketing/visibility/trends'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  return createSuccessResponse(await loadVisibilityBenchmark(site.id, validateQuery(event, visibilityFilterSchema)))
})
