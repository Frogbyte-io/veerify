/**
 * @openapi
 * /api/support/conversations/{id}/tags/{tagId}:
 *   delete:
 *     tags: [Support]
 *     summary: Remove a tag from a conversation
 *     operationId: removeSupportConversationTag
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: tagId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Tag removed }
 *       403: { description: Not a member of this inbox or a project admin }
 *       404: { description: Conversation not found, or tag is not on the conversation }
 */
import { createError } from 'h3'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { changeConversationTag } from '~/server/utils/conversation-tags'
import { requireConversationAccess } from '~/server/utils/support-access'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const conversationId = getRouterParam(event, 'id') as string
  const tagId = getRouterParam(event, 'tagId') as string

  const existing = await requireConversationAccess(conversationId, session.user.id)
  const { changed } = await changeConversationTag({
    existing,
    tagId,
    change: 'remove',
    actorUserId: session.user.id,
  })
  if (!changed) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Tag is not on this conversation'),
    })
  }
  return createSuccessResponse({ deleted: true })
})
