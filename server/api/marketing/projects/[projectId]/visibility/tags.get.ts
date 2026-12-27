/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/tags:
 *   get:
 *     tags: [Marketing]
 *     summary: List the tags on AI visibility prompts
 *     description: Tags exist while a prompt has them. Set them when you create, update or import prompts.
 *     operationId: listVisibilityTags
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Tags by name, each with its number of prompts }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: Project or marketing site not found }
 */
import { eq } from 'drizzle-orm'
import { countTags } from '~/lib/visibility-prompts'
import { db } from '~/server/database/drizzle'
import { aiVisibilityPrompt } from '~/server/database/schema/marketing'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const prompts = await db
    .select({ tags: aiVisibilityPrompt.tags })
    .from(aiVisibilityPrompt)
    .where(eq(aiVisibilityPrompt.siteId, site.id))
  return createSuccessResponse({ tags: countTags(prompts) })
})
