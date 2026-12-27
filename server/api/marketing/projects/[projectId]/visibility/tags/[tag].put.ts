/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/tags/{tag}:
 *   put:
 *     tags: [Marketing]
 *     summary: Rename a tag on every AI visibility prompt
 *     description: Renaming to a tag that is already in use merges the two.
 *     operationId: renameVisibilityTag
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 40 }
 *     responses:
 *       200: { description: How many prompts were changed }
 *       400: { description: Validation failed }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: No prompt has this tag }
 */
import { z } from 'zod'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { replaceSiteTag } from '~/server/services/marketing/visibility/prompt-tags'
import { promptTagSchema } from '~/server/services/marketing/visibility/prompts'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const { name } = await validateBody(event, z.object({ name: promptTagSchema }))
  const changed = await replaceSiteTag(site.id, getRouterParam(event, 'tag', { decode: true }) ?? '', name)
  if (!changed) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'No prompt has this tag'),
    })
  }
  return createSuccessResponse({ prompts: changed })
})
