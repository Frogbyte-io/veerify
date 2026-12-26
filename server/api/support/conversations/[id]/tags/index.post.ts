/**
 * @openapi
 * /api/support/conversations/{id}/tags:
 *   post:
 *     tags: [Support]
 *     summary: Add a tag to a conversation
 *     operationId: addSupportConversationTag
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Tag added }
 *       400: { description: Tag is not part of this project }
 *       403: { description: Not a member of this inbox or a project admin }
 *       404: { description: Conversation not found }
 *       409: { description: This tag is already on the conversation }
 */
import { z } from 'zod'
import { createError } from 'h3'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { changeConversationTag } from '~/server/utils/conversation-tags'
import { requireConversationAccess } from '~/server/utils/support-access'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  tagId: z.string().min(1),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const conversationId = getRouterParam(event, 'id') as string
  const { tagId } = await validateBody(event, bodySchema)

  const existing = await requireConversationAccess(conversationId, session.user.id)
  const { changed, tag } = await changeConversationTag({
    existing,
    tagId,
    change: 'add',
    actorUserId: session.user.id,
  })
  if (!changed) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This tag is already on the conversation'),
    })
  }
  return createSuccessResponse({ tag })
})
