import { createError } from 'h3'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { conversation, conversationMessage, supportOutboundDelivery } from '~/server/database/schema/support'
import { recordConversationActivity, recordConversationStatusEvent } from '~/server/utils/conversation-activity'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { publishConversationEvent } from '~/server/utils/support-realtime'

export const UNDO_ERRORS = { ALREADY_SENT: 'ALREADY_SENT' } as const

function fail(statusCode: 404 | 409, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 404 ? 'Not Found' : 'Conflict',
    data: createErrorResponse(code, message),
  })
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null)
const dateOrNull = (value: string | null) => (value ? new Date(value) : null)

/**
 * Takes back an agent's reply while it is still held for Undo (#38): only its author, only before a worker claimed it
 * (pending, never attempted, not leased, its hold still running). The message and its outbox row go, and what the
 * reply changed on the conversation goes back to how it was, field by field, only where nothing changed it since
 * (the first reply time, the next-reply deadline, the last agent reply, and a resolve sent with it). Returns the text,
 * so the composer gets it back.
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
    if (message.senderUserId !== input.userId) fail(409, ErrorCode.CONFLICT, 'Only its author can undo a reply')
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

    const before = delivery.undoState
    const restore: Partial<typeof conversation.$inferInsert> = {}
    // The reply set these to its own time; put them back unless something else changed them since.
    if (sameTime(conv.firstResponseAt, message.createdAt)) restore.firstResponseAt = dateOrNull(before.firstResponseAt)
    if (sameTime(conv.lastAgentReplyAt, message.createdAt)) {
      restore.lastAgentReplyAt = dateOrNull(before.lastAgentReplyAt)
      if (conv.nextResponseDueAt === null) restore.nextResponseDueAt = dateOrNull(before.nextResponseDueAt)
    }
    // Resolved with the reply ("send and resolve"), and still resolved: back to the status it had.
    const unresolve = conv.status === 'resolved' && before.status !== 'resolved'
    if (unresolve) {
      restore.status = before.status
      restore.resolvedAt = null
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
