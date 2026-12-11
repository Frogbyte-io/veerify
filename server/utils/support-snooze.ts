import { and, asc, eq, isNotNull, lte } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { conversation } from '~/server/database/schema/support'
import { applyConversationStatusTransition } from '~/server/utils/conversation-activity'
import { createLogger } from '~/server/utils/logger'
import { publishConversationEvent } from '~/server/utils/support-realtime'

const logger = createLogger('support-snooze')

/** Conversations woken per pass; the rest wait for the next minute. */
export const SNOOZE_WAKE_BATCH = 200

export interface SnoozeWakeResult {
  due: number
  woken: number
}

/**
 * Reopens snoozed conversations whose time has come (#39): status back to `open`, the wake time cleared, the same
 * activity message and status event a person's change writes (by nobody), then the realtime event so open inboxes
 * move it back. Each row is locked and checked again, so one snoozed again or reopened meanwhile is left alone.
 */
export async function runSnoozeWake(input: { now?: Date; maxBatch?: number } = {}): Promise<SnoozeWakeResult> {
  const now = input.now ?? new Date()
  const due = await db
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(eq(conversation.status, 'snoozed'), isNotNull(conversation.snoozedUntil), lte(conversation.snoozedUntil, now))
    )
    .orderBy(asc(conversation.snoozedUntil))
    .limit(Math.max(1, Math.min(input.maxBatch ?? SNOOZE_WAKE_BATCH, 1000)))

  let woken = 0
  for (const { id } of due) {
    const reopened = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          id: conversation.id,
          projectId: conversation.projectId,
          inboxId: conversation.inboxId,
          status: conversation.status,
          snoozedUntil: conversation.snoozedUntil,
        })
        .from(conversation)
        .where(eq(conversation.id, id))
        .for('update')
      if (!row || row.status !== 'snoozed' || !row.snoozedUntil || row.snoozedUntil > now) return null
      await applyConversationStatusTransition(tx, {
        conversationId: row.id,
        projectId: row.projectId,
        inboxId: row.inboxId,
        toStatus: 'open',
        actorUserId: null,
        occurredAt: now,
      })
      // The transition clears the wake time with the status (`diffConversationPatch`).
      return row
    })
    if (!reopened) continue
    woken++
    await publishConversationEvent({
      type: 'conversation.updated',
      projectId: reopened.projectId,
      inboxId: reopened.inboxId,
      conversationId: reopened.id,
    }).catch((error) => {
      logger.warn('Snooze wake: realtime update failed', {
        conversationId: reopened.id,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }
  return { due: due.length, woken }
}
