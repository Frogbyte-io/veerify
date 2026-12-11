/**
 * Visibility of agent replies held for Undo (#38). Until its hold is released, a held reply exists only for its
 * author: shared reads (the thread for other agents, connected apps, change feeds, automation, threading and quoting)
 * leave it out.
 */
import { eq, or, sql, type SQL } from 'drizzle-orm'
import { conversationMessage, supportOutboundDelivery } from '~/server/database/schema/support'

/** SQL: this message is not an agent reply still held for Undo. */
export function notHeldForUndo(): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${supportOutboundDelivery} WHERE ${supportOutboundDelivery.messageId} = ${conversationMessage.id} AND ${supportOutboundDelivery.hold} IS NOT NULL AND ${supportOutboundDelivery.releasedAt} IS NULL)`
}

/** SQL: this message is visible to `userId`: not held, or held and written by them. */
export function visibleWhileHeld(userId: string): SQL {
  return or(notHeldForUndo(), eq(conversationMessage.senderUserId, userId))!
}
