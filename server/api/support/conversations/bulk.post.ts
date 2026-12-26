/**
 * @openapi
 * /api/support/conversations/bulk:
 *   post:
 *     tags: [Support]
 *     summary: Change many conversations at once
 *     description: >
 *       Applies one change to up to 100 conversations, which may be in different inboxes and projects: `patch` (status,
 *       snooze, priority, assignee, Spam, Trash), `addTagId` or `removeTagId`; send exactly one of the three. Each
 *       conversation is checked and written on its own exactly like the single-conversation routes (inbox access,
 *       activity, SLA, automation, realtime), and a failing one does not stop the others. An item's own `patch`
 *       overrides the shared one. Someone who is assigned several conversations by one request gets one notification.
 *       For Undo, each result carries `previous` (what the change replaced), and an item may carry `expect`: the
 *       conversation is skipped with 409 unless it still has those values, and no assignment notification is sent.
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
 *     responses:
 *       200: { description: "`{ results: [{ conversationId, ok, changed?, previous?, error? }], succeeded, failed }`; `changed` is false when the conversation already was that way" }
 *       400: { description: "Validation failed (more than 100 items, a conversation listed twice, not exactly one kind of change)" }
 *       401: { description: Not authenticated }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { bulkConversationsSchema, runConversationBulk } from '~/server/utils/conversation-bulk'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, bulkConversationsSchema)
  const results = await runConversationBulk({ id: session.user.id, name: session.user.name }, body)
  const succeeded = results.filter((result) => result.ok).length
  return createSuccessResponse({ results, succeeded, failed: results.length - succeeded })
})
