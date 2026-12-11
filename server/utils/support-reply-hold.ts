/**
 * Replies held for Undo (#38). A reply sent from the Inbox is written at once (message + outbox row with `hold`), but
 * until its hold ends it changes nothing else: no reply times or deadline, no auto-claim, no rules, no resolve, no
 * quote or threading by other replies. Undo (`support-undo-send.ts`) then only has to delete it.
 *
 * When the hold ends, `releaseHeldReplies` applies what the reply changes on its conversation, under the conversation
 * lock (the same lock Undo takes first), and marks the row released so the outbox worker may send it. Its follow-ups
 * (the `message_created` rules and "send and resolve") are recorded as due on the same row in that transaction and
 * run by `runHeldReplyFollowUps`, leased so a crashed worker's follow-ups run again later; each rule runs at most once
 * per reply (`eventKey`).
 */
import { and, asc, eq, gt, isNotNull, isNull, lte, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { conversation, conversationMessage, supportOutboundDelivery } from '~/server/database/schema/support'
import { recordConversationActivity } from '~/server/utils/conversation-activity'
import { publishConversationEvent } from '~/server/utils/support-realtime'
import { createLogger } from '~/server/utils/logger'

const logger = createLogger('support-reply-hold')

/** How long a worker owns a released reply's follow-ups before another may run them again. */
export const HOLD_FOLLOW_UP_LEASE_SECONDS = 5 * 60
const RELEASE_BATCH = 50

/** The `message_created` event key of a released reply: each rule runs once for it. */
export const releasedReplyEventKey = (messageId: string) => `message_created:${messageId}`

/**
 * Release one held reply whose hold has ended. Returns false when there is nothing to release (undone, already
 * released, or still within its hold).
 */
export async function releaseHeldReply(deliveryId: string): Promise<boolean> {
  const released = await db.transaction(async (tx) => {
    const [target] = await tx
      .select({ conversationId: conversationMessage.conversationId })
      .from(supportOutboundDelivery)
      .innerJoin(conversationMessage, eq(conversationMessage.id, supportOutboundDelivery.messageId))
      .where(eq(supportOutboundDelivery.id, deliveryId))
    if (!target) return null
    // Conversation first, then the outbox row: the order replies and Undo take them.
    const [conv] = await tx.select().from(conversation).where(eq(conversation.id, target.conversationId)).for('update')
    if (!conv) return null
    const [delivery] = await tx
      .select()
      .from(supportOutboundDelivery)
      .where(
        and(
          eq(supportOutboundDelivery.id, deliveryId),
          isNotNull(supportOutboundDelivery.hold),
          isNull(supportOutboundDelivery.releasedAt),
          lte(supportOutboundDelivery.nextAttemptAt, sql`clock_timestamp()`)
        )
      )
      .for('update')
    if (!delivery?.hold) return null
    const [message] = await tx.select().from(conversationMessage).where(eq(conversationMessage.id, delivery.messageId))
    if (!message) return null

    const sentAt = message.createdAt
    const updates: Partial<typeof conversation.$inferInsert> = { updatedAt: new Date() }
    if (!conv.firstResponseAt) updates.firstResponseAt = sentAt
    if (!conv.lastAgentReplyAt || conv.lastAgentReplyAt < sentAt) updates.lastAgentReplyAt = sentAt
    // The reply answers the customer, unless they wrote again during the hold: that message's deadline stays.
    const [laterIncoming] = await tx
      .select({ id: conversationMessage.id })
      .from(conversationMessage)
      .where(
        and(
          eq(conversationMessage.conversationId, conv.id),
          eq(conversationMessage.kind, 'incoming'),
          gt(conversationMessage.createdAt, sentAt)
        )
      )
      .limit(1)
    if (!laterIncoming) updates.nextResponseDueAt = null
    // Auto-claim, as an unheld reply does at once: only while nobody owns the conversation.
    const claim = !conv.assigneeUserId && message.senderUserId ? message.senderUserId : null
    if (claim) updates.assigneeUserId = claim
    await tx.update(conversation).set(updates).where(eq(conversation.id, conv.id))
    if (claim)
      await recordConversationActivity(tx, conv.id, [{ field: 'assigneeUserId', from: null, to: claim }], claim)

    const followUps = delivery.hold.resolve || delivery.hold.automation
    await tx
      .update(supportOutboundDelivery)
      .set({
        releasedAt: sql`clock_timestamp()`,
        followUpDueAt: followUps ? sql`clock_timestamp()` : null,
        updatedAt: new Date(),
      })
      .where(eq(supportOutboundDelivery.id, delivery.id))
    return { projectId: conv.projectId, inboxId: conv.inboxId, conversationId: conv.id }
  })
  if (!released) return false
  await publishConversationEvent({ type: 'conversation.updated', ...released }).catch(() => {})
  return true
}

/** Release every held reply whose hold has ended (bounded per pass). */
export async function releaseHeldReplies(): Promise<number> {
  const due = await db
    .select({ id: supportOutboundDelivery.id })
    .from(supportOutboundDelivery)
    .where(
      and(
        isNotNull(supportOutboundDelivery.hold),
        isNull(supportOutboundDelivery.releasedAt),
        lte(supportOutboundDelivery.nextAttemptAt, sql`clock_timestamp()`)
      )
    )
    .orderBy(asc(supportOutboundDelivery.nextAttemptAt))
    .limit(RELEASE_BATCH)
  let released = 0
  for (const row of due) {
    try {
      if (await releaseHeldReply(row.id)) released++
    } catch (error) {
      logger.error('Releasing a held reply failed', {
        deliveryId: row.id,
        error: error instanceof Error ? error.message : error,
      })
    }
  }
  return released
}

/** Take the lease on one released reply's due follow-ups. */
async function claimFollowUp() {
  const result = await db.execute<{ id: string; message_id: string; hold: { resolve: boolean; automation: boolean } }>(
    sql`
      UPDATE support_outbound_delivery
      SET follow_up_due_at = clock_timestamp() + make_interval(secs => ${HOLD_FOLLOW_UP_LEASE_SECONDS})
      WHERE id = (
        SELECT id FROM support_outbound_delivery
        WHERE follow_up_due_at IS NOT NULL AND follow_up_due_at <= clock_timestamp()
        ORDER BY follow_up_due_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id, message_id, hold
    `
  )
  return result.rows[0] ?? null
}

/**
 * Run released replies' follow-ups: their `message_created` rules (for that message, once per rule), then "send and
 * resolve" (skipped when the conversation is already resolved or closed). Never throws.
 */
export async function runHeldReplyFollowUps(options: { maxBatch?: number } = {}): Promise<number> {
  const { triggerAutomationEvent } = await import('~/server/utils/automation-engine')
  const { updateConversation } = await import('~/server/utils/conversation-update')
  let ran = 0
  for (let i = 0; i < (options.maxBatch ?? RELEASE_BATCH); i++) {
    let row: Awaited<ReturnType<typeof claimFollowUp>>
    try {
      row = await claimFollowUp()
    } catch (error) {
      logger.error('Claiming a held reply follow-up failed', { error: error instanceof Error ? error.message : error })
      return ran
    }
    if (!row) break
    try {
      const [message] = await db
        .select({
          id: conversationMessage.id,
          conversationId: conversationMessage.conversationId,
          senderUserId: conversationMessage.senderUserId,
        })
        .from(conversationMessage)
        .where(eq(conversationMessage.id, row.message_id))
      if (message) {
        if (row.hold?.automation) {
          await triggerAutomationEvent({
            conversationId: message.conversationId,
            trigger: 'message_created',
            actorUserId: message.senderUserId,
            messageId: message.id,
            eventKey: releasedReplyEventKey(message.id),
          })
        }
        if (row.hold?.resolve && message.senderUserId) {
          const [fresh] = await db.select().from(conversation).where(eq(conversation.id, message.conversationId))
          if (fresh && !['resolved', 'closed'].includes(fresh.status)) {
            const [actor] = await db
              .select({ id: user.id, name: user.name })
              .from(user)
              .where(eq(user.id, message.senderUserId))
            await updateConversation({
              existing: fresh,
              patch: { status: 'resolved' },
              actor: actor ?? { id: message.senderUserId },
            })
          }
        }
      }
      await db
        .update(supportOutboundDelivery)
        .set({ followUpDueAt: null, updatedAt: new Date() })
        .where(eq(supportOutboundDelivery.id, row.id))
      ran++
    } catch (error) {
      // The lease runs out and a later pass tries again; rules already recorded for this reply do not run twice.
      logger.error('A held reply follow-up failed', {
        deliveryId: row.id,
        error: error instanceof Error ? error.message : error,
      })
    }
  }
  return ran
}
