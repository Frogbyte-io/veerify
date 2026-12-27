/**
 * @openapi
 * /api/support/conversations/bulk/undo-replies:
 *   post:
 *     tags: [Support]
 *     summary: Undo several replies that are still waiting to be sent
 *     description: >
 *       Takes back up to 100 held replies, e.g. the ones a macro sent to several conversations (`messageId` of each
 *       result of `POST /api/support/conversations/bulk`). Each one is checked like
 *       `POST /api/support/conversations/{id}/messages/{messageId}/undo`: only its author, only before its hold ends.
 *     operationId: undoSupportReplies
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
 *                   required: [conversationId, messageId]
 *                   properties:
 *                     conversationId: { type: string }
 *                     messageId: { type: string }
 *     responses:
 *       200: { description: "`{ results: [{ conversationId, ok, error? }], succeeded, failed }`; error code `ALREADY_SENT` when it was too late" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { bulkUndoRepliesSchema, undoRepliesBulk } from '~/server/utils/conversation-bulk'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { items } = await validateBody(event, bulkUndoRepliesSchema)
  const results = await undoRepliesBulk(session.user, items)
  const succeeded = results.filter((result) => result.ok).length
  return createSuccessResponse({ results, succeeded, failed: results.length - succeeded })
})
