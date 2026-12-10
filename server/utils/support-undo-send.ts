import { createError } from 'h3'
import { and, eq, gt, isNull, ne } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { conversation, conversationMessage, supportOutboundDelivery } from '~/server/database/schema/support'
import { recordConversationActivity, recordConversationStatusEvent } from '~/server/utils/conversation-activity'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { publishConversationEvent } from '~/server/utils/support-realtime'

export const UNDO_ERRORS = { ALREADY_SENT: 'ALREADY_SENT', LATER_REPLY: 'LATER_REPLY' } as const

const STATUS_MESSAGES = { 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' } as const

function fail(statusCode: keyof typeof STATUS_MESSAGES, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: STATUS_MESSAGES[statusCode],
    data: createErrorResponse(code, message),
  })
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null)
const dateOrNull = (value: string | null) => (value ? new Date(value) : null)

/**
 * Takes back an agent's reply while it is still held for Undo (#38): only its author, only before a worker claimed it
 * (pending, never attempted, not leased, its hold still running). The message and its outbox row go, and what the
 * reply changed on the conversation goes back to how it was, field by field, only where nothing changed it since
 * (the first reply time, the next-reply deadline, the last agent reply, and a resolve sent with it). A reply with a
 * later reply after it cannot be undone: the later reply's snapshot and the conversation's reply times build on it.
 * Returns the text, so the composer gets it back.
 */
export async function undoConversationReply(input: {
  conversationId: string
  messageId: string
  userId: string
  now?: Date
}): Promise<{ body: string; projectId: string; inboxId: string }> {
  const now = input.now ?? new Date()
  const result = await db.transaction(async (tx) => {
    // The conversation first (as replies and status changes take it), then the message's outbox row.
    const [conv] = await tx.select().from(conversation).where(eq(conversation.id, input.conversationId)).for('update')
    if (!conv) fail(404, ErrorCode.NOT_FOUND, 'Conversation not found')
    const [message] = await tx
      .select()
      .from(conversationMessage)
      .where(and(eq(conversationMessage.id, input.messageId), eq(conversationMessage.conversationId, conv.id)))
    if (!message || message.kind !== 'outgoing') fail(404, ErrorCode.NOT_FOUND, 'Message not found')
    if (message.senderUserId !== input.userId) fail(403, ErrorCode.FORBIDDEN, 'Only its author can undo a reply')
    const [delivery] = await tx
      .select()
      .from(supportOutboundDelivery)
      .where(
        and(
          eq(supportOutboundDelivery.messageId, message.id),
          eq(supportOutboundDelivery.kind, 'email'),
          eq(supportOutboundDelivery.status, 'pending'),
          eq(supportOutboundDelivery.attemptCount, 0),
          isNull(supportOutboundDelivery.leaseExpiresAt),
          gt(supportOutboundDelivery.nextAttemptAt, now)
        )
      )
      .for('update')
    if (!delivery?.undoState) fail(409, UNDO_ERRORS.ALREADY_SENT, 'The reply was already sent')
    // Replies are written under the conversation lock held here, so none can slip in after this check.
    const [later] = await tx
      .select({ id: conversationMessage.id })
      .from(conversationMessage)
      .where(
        and(
          eq(conversationMessage.conversationId, conv.id),
          eq(conversationMessage.kind, 'outgoing'),
          ne(conversationMessage.id, message.id),
          gt(conversationMessage.createdAt, message.createdAt)
        )
      )
      .limit(1)
    if (later)
      fail(409, UNDO_ERRORS.LATER_REPLY, 'A later reply was sent after this one, so it can no longer be undone')

    const before = delivery.undoState
    const restore: Partial<typeof conversation.$inferInsert> = {}
    // The reply set these to its own time; put them back unless something else changed them since.
    if (sameTime(conv.firstResponseAt, message.createdAt)) restore.firstResponseAt = dateOrNull(before.firstResponseAt)
    if (sameTime(conv.lastAgentReplyAt, message.createdAt)) {
      restore.lastAgentReplyAt = dateOrNull(before.lastAgentReplyAt)
      if (conv.nextResponseDueAt === null) restore.nextResponseDueAt = dateOrNull(before.nextResponseDueAt)
    }
    // Resolved with the reply ("send and resolve"), and still resolved: back to the status (and, for a closed
    // conversation, the resolution time) it had.
    const unresolve = before.resolve === true && conv.status === 'resolved' && before.status !== 'resolved'
    if (unresolve) {
      restore.status = before.status
      restore.resolvedAt = dateOrNull(before.resolvedAt ?? null)
    }

    // The outbox row goes with the message (cascade).
    await tx.delete(conversationMessage).where(eq(conversationMessage.id, message.id))
    await tx
      .update(conversation)
      .set({ ...restore, updatedAt: now })
      .where(eq(conversation.id, conv.id))
    if (unresolve) {
      const change = { field: 'status' as const, from: 'resolved', to: before.status }
      await recordConversationActivity(tx, conv.id, [change], input.userId)
      await recordConversationStatusEvent(tx, {
        projectId: conv.projectId,
        inboxId: conv.inboxId,
        conversationId: conv.id,
        fromStatus: 'resolved',
        toStatus: before.status,
        actorUserId: input.userId,
        occurredAt: now,
      })
    }
    return { body: message.body ?? '', projectId: conv.projectId, inboxId: conv.inboxId }
  })
  await publishConversationEvent({
    type: 'conversation.updated',
    projectId: result.projectId,
    inboxId: result.inboxId,
    conversationId: input.conversationId,
  }).catch(() => {})
  return result
}
