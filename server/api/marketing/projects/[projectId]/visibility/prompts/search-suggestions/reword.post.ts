/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/prompts/search-suggestions/reword:
 *   post:
 *     tags: [Marketing]
 *     summary: Improve the wording of the Search Console suggestions with AI (not saved)
 *     description: >
 *       The same suggestions as the list, worded by the workspace's own LLM key. Sends the suggested search terms to that
 *       provider, never their impressions, clicks or positions. Shares its limit with the prompt suggestions.
 *     operationId: rewordSearchPromptSuggestions
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Suggestions; one the provider could not improve keeps its own wording }
 *       403: { description: Marketing is not enabled or no project access }
 *       409: { description: No usable LLM key or monthly budget reached or provider out of credit }
 *       429: { description: Rate limit (10 per hour and 40 per day per site) or provider rate limit }
 *       502: { description: Provider error }
 */
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { rewordSearchSuggestions } from '~/server/services/marketing/visibility/search-suggestions'
import { requireSuggestionLimit } from '~/server/services/marketing/visibility/suggest-limit'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { site, organizationId } = await requireVisibilityRequest(event)
  await requireSuggestionLimit(event, { organizationId, siteId: site.id })
  return createSuccessResponse(await rewordSearchSuggestions(site, organizationId))
})
