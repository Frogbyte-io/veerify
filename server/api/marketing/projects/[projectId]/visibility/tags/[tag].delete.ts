/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/tags/{tag}:
 *   delete:
 *     tags: [Marketing]
 *     summary: Remove a tag from every AI visibility prompt
 *     description: The prompts and their answers stay.
 *     operationId: deleteVisibilityTag
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: tag
 *         required: true
 *         description: The tag's name, URL-encoded (ignoring case)
 *         schema: { type: string }
 *     responses:
 *       200: { description: How many prompts were changed }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: No prompt has this tag }
 */
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { replaceSiteTag } from '~/server/services/marketing/visibility/prompt-tags'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const changed = await replaceSiteTag(site.id, getRouterParam(event, 'tag', { decode: true }) ?? '', null)
  if (!changed) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'No prompt has this tag'),
    })
  }
  return createSuccessResponse({ prompts: changed })
})
