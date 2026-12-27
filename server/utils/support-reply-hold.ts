/**
 * Replies held for Undo (#38). A reply sent from the Inbox is written at once (message + outbox row with `hold`), but
 * until its hold ends it exists only for its author (`support-held-replies.ts`) and changes nothing else: no type
 * switch, no reply times or deadline, no auto-claim, no activity time, no rules, no resolve, no realtime event for
 * others. Undo (`support-undo-send.ts`) then only has to delete it.
 *
 * When the hold ends, `releaseHeldReplies` applies what the reply changes on its conversation, under the conversation
 * lock (the same lock Undo takes first), and marks the row released so the outbox worker may send it. Its follow-ups
 * (the type switch's `conversation_updated` rules, its `message_created` rules and "send and resolve") are recorded as
 * due on the same row in that transaction and run by `runHeldReplyFollowUps` in their own pass, leased so a crashed
 * worker's follow-ups run again later and go on where they stopped; each rule runs at most once per reply (`eventKey`).
 */
import { and, asc, desc, eq, gt, isNotNull, isNull, lte, sql } from 'drizzle-orm'
import { isError } from 'h3'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import {
  contact,
  conversation,
  conversationMessage,
  conversationStatusEvent,
  conversationTag,
  supportOutboundDelivery,
  type SupportReplyHold,
} from '~/server/database/schema/support'
import { recordConversationActivity } from '~/server/utils/conversation-activity'
import { countIncoming } from '~/server/utils/support-attachment-finalization'
import { helpdeskAppliesTo } from '~/server/utils/conversation-behaviour'
import { macroPatch } from '~/server/utils/support-macros'
import {
  applyBehaviourSwitch,
  notifyConversationsAssigned,
  planBehaviourSwitch,
  updateConversation,
} from '~/server/utils/conversation-update'
import { runAutomationRules } from '~/server/utils/automation-engine'
import { resolveSlaAssignment } from '~/server/utils/sla-assignment'
import { ACTIVE_STATUSES } from '~/server/utils/support-conversation-list'
import { hasProjectAccess } from '~/server/utils/project-access'
import { requireInboxAccess } from '~/server/utils/support-access'
import { publishConversationEvent } from '~/server/utils/support-realtime'
import { createLogger } from '~/server/utils/logger'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const logger = createLogger('support-reply-hold')

/** How long a worker owns a released reply's follow-ups before another may run them again. */
export const HOLD_FOLLOW_UP_LEASE_SECONDS = 5 * 60
const RELEASE_BATCH = 50
/**
 * How often a released reply's follow-ups are started before they are given up (#242): enough for a restart or a short
 * database problem, never forever. The last attempt records what still fails and goes on with the rest.
 */
export const HOLD_FOLLOW_UP_MAX_ATTEMPTS = 5

/** The `message_created` event key of a released reply: each rule runs once for it. */
export const releasedReplyEventKey = (messageId: string) => `message_created:${messageId}`
const releasedSwitchEventKey = (messageId: string) => `conversation_updated:reply-switch:${messageId}`

/**
 * The customer message filed since the reply was accepted, if any (the newest filed). Decided by intake order, never
 * by a message's own date: delayed mail can carry a Date header older than the reply. Its date is only for SLA math.
 * Runs with the conversation locked, the lock intake takes before filing a message.
 */
async function customerWroteSince(
  tx: Pick<typeof db, 'select'>,
  conversationId: string,
  hold: SupportReplyHold,
  sentAt: Date
): Promise<{ id: string; createdAt: Date } | null> {
  const incoming = and(eq(conversationMessage.conversationId, conversationId), eq(conversationMessage.kind, 'incoming'))
  if (hold.incomingCount !== undefined) {
    if ((await countIncoming(tx, conversationId)) <= hold.incomingCount) return null
    const [row] = await tx
      .select({ id: conversationMessage.id, createdAt: conversationMessage.createdAt })
      .from(conversationMessage)
      .where(incoming)
      .orderBy(desc(conversationMessage.ingestedAt), desc(conversationMessage.id))
      .limit(1)
    return row ?? null
  }
  // Held before the count was recorded: by date, the best there is for those.
  const [row] = await tx
    .select({ id: conversationMessage.id, createdAt: conversationMessage.createdAt })
    .from(conversationMessage)
    .where(and(incoming, gt(conversationMessage.createdAt, sentAt)))
    .orderBy(desc(conversationMessage.createdAt))
    .limit(1)
  return row ?? null
}

/** The next-reply deadline a customer message at `start` gets (as inbound intake works it out). */
async function nextResponseDeadline(tx: Tx, conv: typeof conversation.$inferSelect, start: Date) {
  const [contactRow] = await tx
    .select({ companyId: contact.companyId })
    .from(contact)
    .where(eq(contact.id, conv.contactId))
    .limit(1)
  const tags = await tx
    .select({ tagId: conversationTag.tagId })
    .from(conversationTag)
    .where(eq(conversationTag.conversationId, conv.id))
  const sla = await resolveSlaAssignment(
    {
      projectId: conv.projectId,
      inboxId: conv.inboxId,
      priority: conv.priority,
      companyId: contactRow?.companyId,
      tagIds: tags.map((tag) => tag.tagId),
      start,
      includeNextResponse: true,
      conversation: conv,
    },
    tx
  )
  return sla?.nextResponseDueAt ?? null
}

/** Whether the user can still open this inbox: a reply's author may lose access during its hold (#243). */
async function canWorkInbox(tx: Pick<typeof db, 'select'>, inboxId: string, userId: string): Promise<boolean> {
  try {
    await requireInboxAccess(inboxId, userId, tx)
    return true
  } catch (error) {
    // Only a refusal is an answer; a database error fails the pass, which runs again.
    if (isError(error) && (error.statusCode === 403 || error.statusCode === 404)) return false
    throw error
  }
}

/**
 * Whether a snoozed conversation is open now only because its snooze ended by itself (#254): its newest status change
 * is the wake's, made by nobody. A customer's message reopens it the same way; `customerWroteSince` covers that.
 */
async function wokeBySnooze(tx: Pick<typeof db, 'select'>, conversationId: string): Promise<boolean> {
  const [last] = await tx
    .select({
      from: conversationStatusEvent.fromStatus,
      to: conversationStatusEvent.toStatus,
      actorUserId: conversationStatusEvent.actorUserId,
    })
    .from(conversationStatusEvent)
    .where(eq(conversationStatusEvent.conversationId, conversationId))
    .orderBy(desc(conversationStatusEvent.createdAt))
    .limit(1)
  return last?.from === 'snoozed' && last.to === 'open' && !last.actorUserId
}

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
    const [locked] = await tx
      .select()
      .from(conversation)
      .where(eq(conversation.id, target.conversationId))
      .for('update')
    if (!locked) return null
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
    const hold: SupportReplyHold = delivery.hold
    const now = new Date()
    const actorUserId = message.senderUserId

    // 1. The type switch the reply asked for ("send as plain mail / support case"), as the unheld reply applies it.
    let conv = locked
    let switched = false
    if (hold.behaviour && actorUserId) {
      // Its SLA reads run in this transaction: with a pool of one connection, the pool would wait for ever.
      const plan = await planBehaviourSwitch(locked, hold.behaviour, now, tx)
      if (plan) {
        await applyBehaviourSwitch(tx, locked, plan, actorUserId, now)
        switched = true
        const [afterSwitch] = await tx.select().from(conversation).where(eq(conversation.id, locked.id))
        if (afterSwitch) conv = afterSwitch
      }
    }

    // 2. What the reply changes, against the conversation as it is now.
    const sentAt = message.createdAt
    const updates: Partial<typeof conversation.$inferInsert> = { lastActivityAt: now, updatedAt: now }
    if (!conv.firstResponseAt) updates.firstResponseAt = sentAt
    if (!conv.lastAgentReplyAt || conv.lastAgentReplyAt < sentAt) updates.lastAgentReplyAt = sentAt
    // The reply answers the customer, unless they wrote again during the hold. Then their message keeps its deadline;
    // if it came before the first reply was released, intake gave it none (no first response yet), so it gets one now.
    const incoming = await customerWroteSince(tx, conv.id, hold, sentAt)
    if (!incoming) updates.nextResponseDueAt = null
    else if (!conv.firstResponseAt && helpdeskAppliesTo(conv)) {
      updates.nextResponseDueAt = await nextResponseDeadline(tx, conv, incoming.createdAt)
    }
    // Auto-claim, as an unheld reply does at once: only while nobody owns the conversation, and only for an author who
    // can still work in the inbox (#243).
    // A macro sent with the reply that sets the assignee decides that itself (#41).
    const macroAssigns = hold.macro !== undefined && 'assigneeUserId' in hold.macro.patch
    const claim =
      !macroAssigns && !conv.assigneeUserId && actorUserId && (await canWorkInbox(tx, conv.inboxId, actorUserId))
        ? actorUserId
        : null
    if (claim) updates.assigneeUserId = claim
    await tx.update(conversation).set(updates).where(eq(conversation.id, conv.id))
    if (claim)
      await recordConversationActivity(tx, conv.id, [{ field: 'assigneeUserId', from: null, to: claim }], claim)
    // Shared feeds order by `ingested_at`: the reply enters them now, after any cursor that moved on meanwhile.
    await tx
      .update(conversationMessage)
      .set({ ingestedAt: sql`clock_timestamp()` })
      .where(eq(conversationMessage.id, message.id))

    const followUps = hold.resolve || hold.automation || switched || hold.macro !== undefined
    await tx
      .update(supportOutboundDelivery)
      .set({
        hold: { ...hold, switched, releasedBehaviour: conv.behaviour },
        releasedAt: sql`clock_timestamp()`,
        followUpDueAt: followUps ? sql`clock_timestamp()` : null,
        updatedAt: now,
      })
      .where(eq(supportOutboundDelivery.id, delivery.id))
    return { projectId: conv.projectId, inboxId: conv.inboxId, conversationId: conv.id, messageId: message.id }
  })
  if (!released) return false
  // Now everyone sees it.
  const { messageId, ...target } = released
  await publishConversationEvent({ type: 'message.created', ...target, messageId }).catch(() => {})
  await publishConversationEvent({ type: 'conversation.updated', ...target }).catch(() => {})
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

/** Take the lease on one released reply's due follow-ups; `lease` is its end, which names this owner. */
async function claimFollowUp() {
  const result = await db.execute<{ id: string; message_id: string; hold: SupportReplyHold | null; lease: string }>(sql`
    UPDATE support_outbound_delivery
    SET follow_up_due_at = clock_timestamp() + make_interval(secs => ${HOLD_FOLLOW_UP_LEASE_SECONDS}),
      hold = jsonb_set(hold, '{followUpAttempts}', to_jsonb(coalesce((hold->>'followUpAttempts')::int, 0) + 1))
    WHERE id = (
      SELECT id FROM support_outbound_delivery
      WHERE follow_up_due_at IS NOT NULL AND follow_up_due_at <= clock_timestamp()
      ORDER BY follow_up_due_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, message_id, hold, follow_up_due_at::text AS lease
  `)
  return result.rows[0] ?? null
}

/**
 * Keeps a claimed follow-up's lease while its rules run, however long they take (#243): renewed every third of its
 * length, only while it is still this owner's. `finish` clears the due marker under the same condition, so a worker
 * that lost its lease never ends the attempt that took over.
 */
export function holdFollowUpLease(
  deliveryId: string,
  lease: string,
  renewMs = (HOLD_FOLLOW_UP_LEASE_SECONDS * 1000) / 3
) {
  let current: string | null = lease
  let renewing: Promise<void> = Promise.resolve()
  const renew = async () => {
    if (!current) return
    try {
      const result = await db.execute<{ lease: string }>(sql`
        UPDATE support_outbound_delivery
        SET follow_up_due_at = clock_timestamp() + make_interval(secs => ${HOLD_FOLLOW_UP_LEASE_SECONDS})
        WHERE id = ${deliveryId} AND follow_up_due_at = ${current}::timestamp
        RETURNING follow_up_due_at::text AS lease
      `)
      current = result.rows[0]?.lease ?? null
    } catch (error) {
      // Still ours until it runs out; the next renewal tries again.
      logger.warn('Renewing a held reply follow-up lease failed', {
        deliveryId,
        error: error instanceof Error ? error.message : error,
      })
    }
  }
  const timer = setInterval(() => {
    renewing = renewing.then(renew)
  }, renewMs)
  timer.unref?.()
  const stop = async () => {
    clearInterval(timer)
    await renewing
  }
  return {
    /** Renews now; false when another worker owns the follow-ups. */
    async stillOwned(): Promise<boolean> {
      renewing = renewing.then(renew)
      await renewing
      return current !== null
    },
    stop,
    async finish(): Promise<boolean> {
      await stop()
      if (!current) return false
      const result = await db.execute<{ id: string }>(sql`
        UPDATE support_outbound_delivery
        SET follow_up_due_at = NULL, updated_at = ${new Date().toISOString()}::timestamp
        WHERE id = ${deliveryId} AND follow_up_due_at = ${current}::timestamp
        RETURNING id
      `)
      return result.rows.length > 0
    },
  }
}

/**
 * "Send and resolve" and the macro (#41) of a released reply, checked with the conversation locked. Nothing changes in
 * Spam or Trash, or when the author can no longer open the inbox. The status changes only while that intent still
 * holds: the status it had when the reply was accepted (snoozed included, or open because that snooze ended by
 * itself), the type its sender expected and no customer message filed since. A macro's priority and assignee are left
 * alone when someone changed them during the hold. Returns the conversation and who was given it, to notify them.
 */
async function applyAfterRelease(
  message: { id: string; conversationId: string; senderUserId: string; createdAt: Date },
  hold: SupportReplyHold
) {
  const [fresh] = await db.select().from(conversation).where(eq(conversation.id, message.conversationId))
  if (!fresh) return null
  const [author] = await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, message.senderUserId))
  const actor = author ?? { id: message.senderUserId, name: null }
  // The type the sender asked for, else the one they saw; someone else's switch during the hold is neither (#243).
  const expectedBehaviour = hold.behaviour ?? hold.startBehaviour ?? hold.releasedBehaviour
  const wanted = macroPatch(hold.macro, hold.resolve)
  if (wanted.assigneeUserId && !(await hasProjectAccess(fresh.projectId, wanted.assigneeUserId))) {
    delete wanted.assigneeUserId
  }

  const statusStillHolds = async (locked: typeof conversation.$inferSelect, tx: Tx) =>
    (hold.startStatus
      ? locked.status === hold.startStatus ||
        (hold.startStatus === 'snoozed' && locked.status === 'open' && (await wokeBySnooze(tx, locked.id)))
      : (ACTIVE_STATUSES as readonly string[]).includes(locked.status)) &&
    !(wanted.status === 'resolved' && ['resolved', 'closed'].includes(locked.status)) &&
    locked.status === fresh.status &&
    (!expectedBehaviour || locked.behaviour === expectedBehaviour) &&
    !(await customerWroteSince(tx, locked.id, hold, message.createdAt))

  const { assignedTo } = await updateConversation({
    existing: fresh,
    patch: wanted,
    actor,
    notifyAssignee: false,
    ...(hold.macro ? { macro: hold.macro, tags: { add: hold.macro.addTagIds } } : {}),
    guard: async (locked, tx) => {
      if (locked.spamAt || locked.deletedAt || !(await canWorkInbox(tx, locked.inboxId, message.senderUserId))) {
        return false
      }
      const patch = { ...wanted }
      if (patch.status !== undefined && !(await statusStillHolds(locked, tx))) {
        delete patch.status
        delete patch.snoozedUntil
      }
      if (locked.priority !== (hold.startPriority ?? null)) delete patch.priority
      if (locked.assigneeUserId !== (hold.startAssigneeUserId ?? null)) delete patch.assigneeUserId
      return patch
    },
  })
  return assignedTo ? { conversation: fresh, assignedTo, actor } : null
}

/**
 * Run released replies' follow-ups, in their own pass (they never hold up sending): the type switch's
 * `conversation_updated` rules, the reply's `message_created` rules (for that message, once per rule), then its
 * macro and "send and resolve" as far as they still apply. A step that fails unexpectedly keeps the rest for a later attempt, up to
 * `HOLD_FOLLOW_UP_MAX_ATTEMPTS`; the last one runs every step it can and ends. Never throws.
 */
export async function runHeldReplyFollowUps(options: { maxBatch?: number } = {}): Promise<number> {
  let ran = 0
  const assigned: NonNullable<Awaited<ReturnType<typeof applyAfterRelease>>>[] = []
  for (let i = 0; i < (options.maxBatch ?? RELEASE_BATCH); i++) {
    let row: Awaited<ReturnType<typeof claimFollowUp>>
    try {
      row = await claimFollowUp()
    } catch (error) {
      logger.error('Claiming a held reply follow-up failed', { error: error instanceof Error ? error.message : error })
      break
    }
    if (!row) break
    const lease = holdFollowUpLease(row.id, row.lease)
    try {
      const [message] = await db
        .select({
          id: conversationMessage.id,
          conversationId: conversationMessage.conversationId,
          senderUserId: conversationMessage.senderUserId,
          createdAt: conversationMessage.createdAt,
        })
        .from(conversationMessage)
        .where(eq(conversationMessage.id, row.message_id))
      const hold = row.hold
      const attempt = hold?.followUpAttempts ?? 1
      const finalAttempt = attempt >= HOLD_FOLLOW_UP_MAX_ATTEMPTS
      const step = async (name: string, run: () => Promise<unknown>) => {
        try {
          await run()
        } catch (error) {
          if (!finalAttempt) throw error
          logger.error('Giving up on a held reply follow-up', {
            deliveryId: row.id,
            step: name,
            attempt,
            error: error instanceof Error ? error.message : error,
          })
        }
      }
      // More starts than attempts allowed: the last one never came back either, so nothing is started again.
      if (attempt > HOLD_FOLLOW_UP_MAX_ATTEMPTS) {
        logger.error('Giving up on a held reply follow-up', { deliveryId: row.id, attempt })
      } else if (message && hold) {
        if (hold.switched) {
          await step('switch rules', () =>
            runAutomationRules({
              conversationId: message.conversationId,
              trigger: 'conversation_updated',
              actorUserId: message.senderUserId,
              eventKey: releasedSwitchEventKey(message.id),
              finalAttempt,
            })
          )
        }
        if (hold.automation) {
          await step('reply rules', () =>
            runAutomationRules({
              conversationId: message.conversationId,
              trigger: 'message_created',
              actorUserId: message.senderUserId,
              messageId: message.id,
              eventKey: releasedReplyEventKey(message.id),
              finalAttempt,
            })
          )
        }
        const { senderUserId } = message
        if ((hold.resolve || hold.macro) && senderUserId && (await lease.stillOwned())) {
          await step(hold.macro ? 'macro' : 'resolve', async () => {
            const given = await applyAfterRelease({ ...message, senderUserId }, hold)
            if (given) assigned.push(given)
          })
        }
      }
      if (await lease.finish()) ran++
      else logger.warn('A held reply follow-up outlived its lease', { deliveryId: row.id })
    } catch (error) {
      // The lease runs out and a later pass tries again; what its rules already did is stored and not done twice.
      logger.error('A held reply follow-up failed', {
        deliveryId: row.id,
        error: error instanceof Error ? error.message : error,
      })
    } finally {
      await lease.stop()
    }
  }
  // A macro sent to many conversations gives them to one person: tell them once.
  const groups = new Map<string, typeof assigned>()
  for (const given of assigned) {
    const key = `${given.actor.id}:${given.assignedTo}`
    groups.set(key, [...(groups.get(key) ?? []), given])
  }
  for (const group of groups.values()) {
    notifyConversationsAssigned(
      group.map((given) => given.conversation),
      group[0]!.assignedTo,
      group[0]!.actor
    )
  }
  return ran
}
