/**
 * @openapi
 * /api/support/conversations/bulk:
 *   post:
 *     tags: [Support]
 *     summary: Change many conversations at once
 *     description: >
 *       Applies one change to up to 100 conversations, which may be in different inboxes and projects: `patch` (status,
 *       snooze, priority, assignee, Spam, Trash), `addTagId`, `removeTagId` or `macroId`; send exactly one of them. Each
 *       conversation is checked and written on its own exactly like the single-conversation routes (inbox access,
 *       activity, SLA, automation, realtime), and a failing one does not stop the others. An item's own `patch`
 *       overrides the shared one. Someone who is assigned several conversations by one request gets one notification.
 *       For Undo, each result carries `previous` (what the change replaced), and an item may carry `expect`: the
 *       conversation is skipped with 409 unless it still has those values, and no assignment notification is sent.
 *       `macroId` runs an Inbox macro (`GET /api/support/macros`) on conversations of its project: its changes are made
 *       together, with one activity message, and each result carries `addedTagIds` (undo with the item's `patch` and
 *       `removeTagIds`). A macro with a reply needs `sendReply`: true emails the reply to every conversation's
 *       customer, false makes only the other changes. Sent with a browser session, the replies are held for Undo
 *       (`undoMs`; take them back with `POST /api/support/conversations/bulk/undo-replies`) and the macro's other
 *       changes are made when they go out; with an API key both happen at once.
 *       Works with a session cookie or a personal API key.
 *     operationId: bulkUpdateSupportConversations
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [items]
 *             properties:
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 100
 *                 items:
 *                   type: object
 *                   required: [conversationId]
 *                   properties:
 *                     conversationId: { type: string }
 *                     patch: { type: object, description: "This conversation's own values, over the shared patch" }
 *                     removeTagIds: { type: array, maxItems: 10, items: { type: string }, description: "Tags to take off this conversation, with or without a patch (Undo of a macro)" }
 *                     expect:
 *                       type: object
 *                       description: "With patch: skip the conversation (409) unless it still has these values (Undo)"
 *                       properties:
 *                         status: { type: string }
 *                         priority: { type: string, nullable: true }
 *                         assigneeUserId: { type: string, nullable: true }
 *                         spam: { type: boolean }
 *                         deleted: { type: boolean }
 *               patch:
 *                 type: object
 *                 properties:
 *                   status: { type: string, enum: [open, pending, resolved, snoozed, closed] }
 *                   snoozedUntil: { type: string, format: date-time, nullable: true, description: "As on the single-conversation route" }
 *                   openIfPast: { type: boolean, description: "As on the single-conversation route" }
 *                   priority: { type: string, enum: [low, normal, high, urgent], nullable: true }
 *                   assigneeUserId: { type: string, nullable: true }
 *                   spam: { type: boolean, description: Move to Spam (true) or back out of it (false) }
 *                   deleted: { type: boolean, description: Move to Trash (true) or restore (false) }
 *               addTagId: { type: string, description: A tag of the conversations' project }
 *               removeTagId: { type: string }
 *               macroId: { type: string }
 *               sendReply: { type: boolean, description: "Required with a macro that has a reply" }
 *               macroUpdatedAt: { type: string, format: date-time, description: "The macro's updatedAt as you read it: 409 when it was edited since" }
 *     responses:
 *       200: { description: "`{ results: [{ conversationId, ok, changed?, previous?, addedTagIds?, messageId?, undoMs?, error? }], succeeded, failed, macro? }`; `macro` is what a macro set (`{ id, name, patch, addTagIds }`); `changed` is false when the conversation already was that way" }
 *       400: { description: "Validation failed (more than 100 items, a conversation listed twice, not exactly one kind of change, a macro with a reply without `sendReply`)" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a member of the macro's project" }
 *       404: { description: Macro not found }
 *       409: { description: "The macro was edited since `macroUpdatedAt`" }
 */
import { isCredentialPrincipal, requireAuth } from '~/server/utils/auth-middleware'
import { bulkConversationsSchema, prepareBulkMacro, runConversationBulk } from '~/server/utils/conversation-bulk'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, bulkConversationsSchema)
  // Like a single reply: a person in the Inbox can undo what a macro sends (#38), API keys send at once.
  const macro = await prepareBulkMacro(body, session.user, !isCredentialPrincipal(session))
  const results = await runConversationBulk(session.user, body, macro)
  const succeeded = results.filter((result) => result.ok).length
  return createSuccessResponse({ results, succeeded, failed: results.length - succeeded, macro: macro?.resolved })
})
