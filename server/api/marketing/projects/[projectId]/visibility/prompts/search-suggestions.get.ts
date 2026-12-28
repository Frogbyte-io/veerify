/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/prompts/search-suggestions:
 *   get:
 *     tags: [Marketing]
 *     summary: AI visibility prompts from Search Console queries (not saved)
 *     description: >
 *       Questions made from the site's own Search Console queries of the latest 28 days, most impressions first: "best",
 *       "vs", "alternatives to", how-to and other questions, in English and Norwegian. Queries with the brand name, with
 *       fewer than 10 impressions, or already tracked are left out. No AI is used. Each has `text`, `query`, `kind`,
 *       `locale`, `impressions`, `clicks` and `position`; save one with `source: gsc` and `sourceQuery`.
 *       `status` is `unavailable` (this server has no Search Console), `not_connected`, `no_data` or `ready`.
 *     operationId: listSearchPromptSuggestions
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Up to 20 suggestions, empty when Search Console is not connected' }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: No marketing site is set up }
 */
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { loadSearchSuggestions } from '~/server/services/marketing/visibility/search-suggestions'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  return createSuccessResponse(await loadSearchSuggestions(site))
})
