/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/prompts/bulk:
 *   post:
 *     tags: [Marketing]
 *     summary: Tag, untag, activate, pause or delete several AI visibility prompts
 *     description: >
 *       All or nothing. Deleting a prompt also deletes its collected answers. Ids that are not prompts of
 *       this project come back in `missing`.
 *     operationId: bulkUpdateVisibilityPrompts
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
 *             required: [promptIds, action]
 *             properties:
 *               promptIds: { type: array, minItems: 1, maxItems: 100, items: { type: string } }
 *               action: { type: string, enum: [tag, untag, activate, pause, delete] }
 *               tags:
 *                 type: array
 *                 description: The tags to add or remove; required for `tag` and `untag`
 *                 items: { type: string, maxLength: 40 }
 *     responses:
 *       200: { description: Every prompt of the project after the change }
 *       400: { description: Validation failed }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: Project or marketing site not found }
 *       409: { description: More than 25 active prompts, or more than 10 tags on a prompt }
 */
import { z } from 'zod'
import { MAX_TAGS_PER_PROMPT } from '~/lib/visibility-prompts'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { bulkUpdatePrompts } from '~/server/services/marketing/visibility/prompt-tags'
import { MAX_ACTIVE_PROMPTS, MAX_TOTAL_PROMPTS, promptTagsSchema } from '~/server/services/marketing/visibility/prompts'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z
  .object({
    promptIds: z.array(z.string().min(1)).min(1).max(MAX_TOTAL_PROMPTS),
    action: z.enum(['tag', 'untag', 'activate', 'pause', 'delete']),
    tags: promptTagsSchema.default([]),
  })
  .refine((value) => !['tag', 'untag'].includes(value.action) || value.tags.length > 0, {
    message: 'Choose at least one tag',
    path: ['tags'],
  })

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const result = await bulkUpdatePrompts(site.id, await validateBody(event, bodySchema))
  if (!result.ok) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(
        ErrorCode.CONFLICT,
        result.reason === 'active_cap'
          ? `You can have at most ${MAX_ACTIVE_PROMPTS} active prompts`
          : `A prompt can have at most ${MAX_TAGS_PER_PROMPT} tags`
      ),
    })
  }
  return createSuccessResponse({ prompts: result.prompts, missing: result.missing })
})
