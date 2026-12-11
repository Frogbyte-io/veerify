import { createError } from 'h3'
import { and, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { conversation, conversationMessage, supportOutboundDelivery } from '~/server/database/schema/support'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { publishConversationEvent } from '~/server/utils/support-realtime'

export const UNDO_ERRORS = { ALREADY_SENT: 'ALREADY_SENT' } as const

const STATUS_MESSAGES = { 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' } as const

function fail(statusCode: keyof typeof STATUS_MESSAGES, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: STATUS_MESSAGES[statusCode],
    data: createErrorResponse(code, message),
  })
}

/**
 * Takes back an agent's reply while it is still held for Undo (#38): only its author, only before its hold ends
 * (database clock) and before it was released. A held reply has changed nothing else on the conversation (its reply
 * times, deadline, auto-claim, rules and resolve wait for the release, `support-reply-hold.ts`), so Undo only removes
 * the message and its outbox row. Returns the text, so the composer gets it back.
 */
export async function undoConversationReply(input: {
  conversationId: string
  messageId: string
  userId: string
}): Promise<{ body: string; projectId: string; inboxId: string }> {
  const result = await db.transaction(async (tx) => {
    // The conversation first (as replies and the release take it), then the message's outbox row.
    const [conv] = await tx.select().from(conversation).where(eq(conversation.id, input.conversationId)).for('update')
    if (!conv) fail(404, ErrorCode.NOT_FOUND, 'Conversation not found')
    const [message] = await tx
      .select()
      .from(conversationMessage)
      .where(and(eq(conversationMessage.id, input.messageId), eq(conversationMessage.conversationId, conv.id)))
    if (!message || message.kind !== 'outgoing') fail(404, ErrorCode.NOT_FOUND, 'Message not found')
    if (message.senderUserId !== input.userId) fail(403, ErrorCode.FORBIDDEN, 'Only its author can undo a reply')
    const [delivery] = await tx
      .select({ id: supportOutboundDelivery.id })
      .from(supportOutboundDelivery)
      .where(
        and(
          eq(supportOutboundDelivery.messageId, message.id),
          eq(supportOutboundDelivery.kind, 'email'),
          eq(supportOutboundDelivery.status, 'pending'),
          eq(supportOutboundDelivery.attemptCount, 0),
          isNotNull(supportOutboundDelivery.hold),
          isNull(supportOutboundDelivery.releasedAt),
          gt(supportOutboundDelivery.nextAttemptAt, sql`clock_timestamp()`)
        )
      )
      .for('update')
    if (!delivery) fail(409, UNDO_ERRORS.ALREADY_SENT, 'The reply was already sent')

    // The outbox row goes with the message (cascade).
    await tx.delete(conversationMessage).where(eq(conversationMessage.id, message.id))
    await tx.update(conversation).set({ updatedAt: new Date() }).where(eq(conversation.id, conv.id))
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
