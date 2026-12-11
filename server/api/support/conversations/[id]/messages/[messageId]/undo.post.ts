/**
 * @openapi
 * /api/support/conversations/{id}/messages/{messageId}/undo:
 *   post:
 *     tags: [Support]
 *     summary: Undo a reply that is still waiting to be sent
 *     description: >
 *       A reply sent from the Inbox waits 20 seconds before it goes out (`undoUntil` on the reply). Until then it
 *       changes nothing else on the conversation, and its author can take it back: the message is removed and its
 *       text is answered so it can be edited again. Its reply times, auto-claim, rules and a resolve sent with it
 *       apply only when the hold ends. Replies with attachments, and replies sent with a personal API key, are sent
 *       at once and cannot be undone. Requires a session cookie or a personal API key.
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
 *       403: { description: "No access to this conversation, or not your reply" }
 *       404: { description: Conversation or message not found }
 *       409: { description: "Already sent or released (`ALREADY_SENT`)" }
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
