/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/trends:
 *   get:
 *     tags: [Marketing]
 *     summary: AI visibility per week
 *     description: >
 *       Weekly figures (weeks start on Monday, UTC) with one series per competitor, engine or tag: `visibility`,
 *       `position`, `shareOfVoice` and `sentiment`, as in the benchmark. A week without a finished run, or a figure
 *       that was not measured, is null. Without `from` and `to`: the 12 weeks up to the latest finished run. At most the
 *       newest 60 runs of a time range are read (`truncated` is true when there were more).
 *     operationId: getVisibilityTrends
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: split
 *         description: What the series are
 *         schema: { type: string, enum: [competitor, provider, tag], default: competitor }
 *       - in: query
 *         name: subject
 *         description: Whose figures are split by engine or tag, `brand` or the id of a competitor term
 *         schema: { type: string, default: brand }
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
 *       200: { description: AI visibility per week }
 *       400: { description: A filter is not valid }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: No marketing site is set up }
 */
import { z } from 'zod'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { visibilityFilterSchema } from '~/server/services/marketing/visibility/filters'
import { loadVisibilityTrends } from '~/server/services/marketing/visibility/trends'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'

const optionsSchema = z.object({
  split: z.enum(['competitor', 'provider', 'tag']).default('competitor'),
  subject: z.string().max(100).optional(),
})

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const filters = validateQuery(event, visibilityFilterSchema)
  return createSuccessResponse(await loadVisibilityTrends(site.id, filters, validateQuery(event, optionsSchema)))
})
