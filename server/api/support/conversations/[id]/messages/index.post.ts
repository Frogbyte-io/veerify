/**
 * @openapi
 * /api/support/conversations/{id}/messages:
 *   post:
 *     tags: [Support]
 *     summary: Write an agent reply or an internal note to a conversation
 *     description: >
 *       Only `outgoing` (customer-visible reply) and `note` (internal-only)
 *       kinds may be created here - `incoming` is written by the mail
 *       pipeline and `activity` by the system, never by an agent directly.
 *       `isPrivate` is derived from `kind` server-side and is never taken
 *       from the request body, since a private note rendered as a public
 *       reply is the worst failure mode in a support tool. An `outgoing`
 *       message atomically claims an unassigned conversation for the replying
 *       agent, writes the matching activity, and enqueues the durable outbox
 *       delivery in the same transaction; a `note` never claims or dispatches
 *       mail.
 *
 *       Four optional fields apply to `outgoing` messages only (400 for a
 *       note). `fromAddressId` sends the reply from one of the inbox's own
 *       addresses instead of the default (see `canSendFrom` on
 *       `GET /api/support/inboxes/{id}/addresses`); the project sender policy
 *       still applies. `behaviour` turns the conversation into plain mail or a
 *       support case in the same transaction as the message, with the effects
 *       of `PATCH /api/support/conversations/{id}`; if the reply is rejected
 *       the type is not changed. `resolve` sets the status to `resolved` after
 *       the message is committed, as that PATCH would. The response carries
 *       `resolved: true` when it did, and `false` when `resolve` was not
 *       requested, the conversation was already resolved, or resolving failed
 *       (the message is sent either way). A reply sent with a browser session
 *       and no attachments is held for Undo: `undoUntil` and `undoMs` say when
 *       the hold ends, and until then the reply changes nothing else on the
 *       conversation; its resolve (`resolved` is then false) and its reply
 *       times, auto-claim and rules apply when the hold ends. `macroId` names the Inbox macro the reply came from:
 *       its changes (status, priority, assignee, tags) are made once the reply is sent, together and with one activity
 *       message. The text is `body` as sent, not the macro's.
 *     operationId: createSupportConversationMessage
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [kind, body]
 *             properties:
 *               kind: { type: string, enum: [outgoing, note] }
 *               body: { type: string, minLength: 1, maxLength: 50000 }
 *               bodyHtml: { type: string, maxLength: 200000 }
 *               attachments:
 *                 type: array
 *                 maxItems: 10
 *                 items:
 *                   type: object
 *                   required: [uploadId]
 *                   properties:
 *                     uploadId: { type: string }
 *               fromAddressId: { type: string, description: "A custom, non-catch-all address of this inbox on a verified project email domain; outgoing only" }
 *               behaviour: { type: string, enum: [mail, helpdesk], description: "Turn the conversation into plain mail or a support case with this reply; outgoing only" }
 *               resolve: { type: boolean, description: "Resolve the conversation after sending; outgoing only" }
 *               macroId: { type: string, description: "A macro of the conversation's project, whose changes go with this reply; outgoing only" }
 *     responses:
 *       200: { description: "Message created: `{ message, resolved, previous?, undoUntil?, undoMs? }`; `previous` is the status and snoozedUntil the resolve replaced" }
 *       400: { description: "Validation failed, `fromAddressId` cannot be used to send from, or `fromAddressId`, `behaviour`, `resolve` or `macroId` on a note" }
 *       403: { description: Not a member of this inbox or a project admin }
 *       404: { description: Conversation or macro not found }
 *       409: { description: "The inbox has no sending address, the contact has no email address, or (project sender policy) the inbox's From address is on a domain the project has not verified (SENDER_NOT_VERIFIED)" }
 */
import { createConversationReply, conversationReplySchema } from '~/server/utils/conversation-reply'
import { createSuccessResponse } from '~/server/utils/response'
import { isCredentialPrincipal, requireAuth } from '~/server/utils/auth-middleware'
import { requireConversationAccess } from '~/server/utils/support-access'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const conversationId = getRouterParam(event, 'id') as string
  const body = await validateBody(event, conversationReplySchema)
  const existing = await requireConversationAccess(conversationId, session.user.id)
  // A person replying from the Inbox gets a short window to undo the reply (#38); API keys send at once.
  const holdForUndo = !isCredentialPrincipal(session)
  return createSuccessResponse(await createConversationReply({ existing, actor: session.user, body, holdForUndo }))
})
