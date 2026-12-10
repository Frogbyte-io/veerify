/**
 * @openapi
 * /api/support/conversations/{id}/messages/{messageId}/undo:
 *   post:
 *     tags: [Support]
 *     summary: Undo a reply that is still waiting to be sent
 *     description: >
 *       A reply sent from the Inbox waits 20 seconds before it goes out. Within that time its author can take it back:
 *       the message is removed, and what it changed on the conversation (first reply time, next-reply deadline, a
 *       resolve sent with it) goes back to how it was. A reply with a later reply after it cannot be undone. Answers the reply's text so it can be edited again. Replies
 *       with attachments, and replies sent with a personal API key, are sent at once and cannot be undone. Requires a
 *       session cookie or a personal API key.
 *     operationId: undoSupportReply
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: messageId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ body }`: the reply's text" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this conversation, or not your reply }
 *       404: { description: Conversation or message not found }
 *       409: { description: "Already sent (`ALREADY_SENT`), or a later reply was sent after it (`LATER_REPLY`)" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { requireConversationAccess } from '~/server/utils/support-access'
import { undoConversationReply } from '~/server/utils/support-undo-send'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const conversationId = getRouterParam(event, 'id') as string
  const messageId = getRouterParam(event, 'messageId') as string
  await requireConversationAccess(conversationId, session.user.id)
  const { body } = await undoConversationReply({ conversationId, messageId, userId: session.user.id })
  return createSuccessResponse({ body })
})
