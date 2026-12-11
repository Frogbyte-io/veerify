import { randomUUID } from 'node:crypto'
import { and, eq, gte, isNotNull, lt, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  conversation,
  conversationAttachment,
  conversationMessage,
  supportOutboundDelivery,
  type SupportReplyHold,
} from '~/server/database/schema/support'
import {
  sendEmail as defaultSendEmail,
  type EmailAttachment,
  type SendEmailOptions,
  type SendEmailResult,
} from '~/lib/email'
import { getConfiguredChannelDriver, getConfiguredChannelProviderName } from '~/server/services/support-channels'
import { getStorageProvider } from '~/server/utils/storage'
import { SUPPORT_MAX_MESSAGE_ATTACHMENT_BYTES } from '~/server/utils/support-attachments'
import { publishConversationEvent } from '~/server/utils/support-realtime'
import { createLogger } from '~/server/utils/logger'
import { recordSupportMetric } from '~/server/utils/support-observability'
import { isSenderAllowedForProject } from '~/server/utils/sender-enforcement'
import { resolveEffectiveSenderPolicy } from '~/server/utils/sending-domains'
import { createSupportSendEmail } from '~/server/utils/support-mail-transport'
import { clearReplyFailureNotification, notifyReplyFailed } from '~/server/utils/reply-failure-notifications'
import {
  DELIVERY_ABANDONED,
  SENDER_DOMAIN_NOT_AUTHORIZED as SENDER_DOMAIN_NOT_AUTHORIZED_MARKER,
  isSenderRefusalText,
} from '~/lib/support-delivery-errors'

const logger = createLogger('outbound-delivery')

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Durable outbound-delivery outbox (design.md, delta D-21).
 *
 * Message insertion and outbox enqueue are one transaction (`enqueueOutboundDelivery`
 * is called with the caller's `tx`); a worker claims and retries delivery, so a
 * request-lifetime background promise is never the only copy of "this needs sending".
 *
 * `payload` carries attachments as storage-key *references*
 * (`OutboundAttachment`), never resolved bytes - `lib/email.ts`'s `EmailAttachment`
 * is the resolved-bytes shape, and resolving a key to bytes is this module's job,
 * not the enqueuing endpoint's.
 */

/** One attachment reference in a queued delivery's payload - a storage key, not bytes. */
export interface OutboundAttachment {
  filename: string
  contentType?: string
  storageKey: string
  cid?: string
}

/** Everything the worker needs to send one message, minus resolved attachment bytes. */
export interface OutboundDeliveryPayload {
  to: string | string[]
  cc?: string[]
  subject: string
  html?: string
  text?: string
  from?: { address: string; name?: string }
  replyTo?: string
  headers?: Record<string, string>
  attachments?: OutboundAttachment[]
}

/** How long a claim is held before another worker pass may take it over. */
export const OUTBOUND_DELIVERY_CLAIM_LEASE_SECONDS = 5 * 60

/** Attempts before a delivery stops retrying and becomes terminal. */
export const MAX_DELIVERY_ATTEMPTS = 5

const MAX_RETRY_DELAY_MS = 15 * 60 * 1000

/** Exponential retry delay with bounded ±20% jitter. */
export function computeNextAttemptAt(attemptCount: number, now: Date, random: () => number = Math.random): Date {
  const baseDelay = Math.min(60_000 * 2 ** Math.max(0, attemptCount - 1), MAX_RETRY_DELAY_MS)
  const jitter = 0.8 + Math.min(1, Math.max(0, random())) * 0.4
  return new Date(now.getTime() + Math.round(baseDelay * jitter))
}

/**
 * Insert a pending delivery inside the caller's transaction.
 *
 * Called from the same transaction that inserts the `conversationMessage`
 * (SUP-04-4) so a message never exists without something that will attempt to
 * send it. The unique `(messageId, kind)` index is the actual guarantee -
 * this function does not itself defend against a duplicate enqueue.
 */
export async function enqueueOutboundDelivery(
  tx: Tx,
  input: {
    messageId: string
    kind?: string
    payload: OutboundDeliveryPayload
    idempotencyKey?: string
    /**
     * Hold the reply for Undo (#38) for `ms`, counted on the database clock from this insert (after the caller's lock
     * waits): it is not sent, and changes nothing else, until `releaseHeldReplies` releases it.
     */
    hold?: { ms: number } & SupportReplyHold
  }
): Promise<{ undoUntil: Date; undoMs: number } | null> {
  const now = new Date()
  const deliveryId = randomUUID()
  const hold = input.hold
  const [row] = await tx
    .insert(supportOutboundDelivery)
    .values({
      id: deliveryId,
      messageId: input.messageId,
      kind: input.kind ?? 'email',
      payload: input.payload,
      idempotencyKey: input.idempotencyKey ?? randomUUID(),
      ...(hold
        ? {
            nextAttemptAt: sql`clock_timestamp() + make_interval(secs => ${hold.ms / 1000})`,
            hold: { resolve: hold.resolve, automation: hold.automation },
          }
        : {}),
      createdAt: now,
      updatedAt: now,
    })
    .returning({
      nextAttemptAt: supportOutboundDelivery.nextAttemptAt,
      undoMs: sql<number>`floor(extract(epoch from (${supportOutboundDelivery.nextAttemptAt} - clock_timestamp())) * 1000)::int`,
    })

  // Emitted inside the caller's transaction, so a rollback leaves a queued
  // count with no row behind it. Accepted rather than papered over: this
  // function only ever receives a `tx`, and the alternative is threading a
  // post-commit hook through every enqueuing endpoint. Treat `queued` as an
  // upper bound and compare it against `sent` + `failed`, not as an exact
  // depth - the outbox table itself is the authority on what is pending.
  recordSupportMetric('support.delivery.queued', {
    deliveryId,
    messageId: input.messageId,
    kind: input.kind ?? 'email',
  })
  return hold && row?.nextAttemptAt ? { undoUntil: row.nextAttemptAt, undoMs: Math.max(0, Number(row.undoMs)) } : null
}

/** SQL: this message is not an agent reply still held for Undo (#38). Quotes and threading must skip held replies. */
export function notHeldForUndo() {
  return sql`NOT EXISTS (SELECT 1 FROM ${supportOutboundDelivery} WHERE ${supportOutboundDelivery.messageId} = ${conversationMessage.id} AND ${supportOutboundDelivery.hold} IS NOT NULL AND ${supportOutboundDelivery.releasedAt} IS NULL)`
}

export interface OutboundClaim {
  id: string
  messageId: string
  kind: string
  payload: OutboundDeliveryPayload
  idempotencyKey: string
  attemptCount: number
  provider?: string
  providerAccountKey?: string
}

export interface DeliveryCorrelationInput {
  correlationKey: string | null
  provider: string
  providerAccountKey: string
  providerMessageId: string | null
  recipient: string | null
}

export interface DeliveryCorrelationCandidate {
  messageId: string
  conversationId: string
  idempotencyKey: string
  provider: string | null
  providerAccountKey: string | null
  providerMessageId: string | null
  payload: OutboundDeliveryPayload
}

function payloadRecipients(payload: OutboundDeliveryPayload): string[] {
  const to = Array.isArray(payload.to) ? payload.to : [payload.to]
  return [...to, ...(payload.cc ?? [])].map((value) => value.trim().toLowerCase())
}

/** Select only an identity-exact outbox row; ambiguous provider fallbacks fail closed. */
export function selectDeliveryCorrelationCandidate(
  input: DeliveryCorrelationInput,
  candidates: DeliveryCorrelationCandidate[]
): DeliveryCorrelationCandidate | null {
  if (input.correlationKey) {
    const primary = candidates.filter((candidate) => candidate.idempotencyKey === input.correlationKey)
    if (primary.length === 1) return primary[0]
  }

  if (!input.providerMessageId || !input.recipient) return null
  const recipient = input.recipient.trim().toLowerCase()
  const fallback = candidates.filter(
    (candidate) =>
      candidate.provider === input.provider &&
      candidate.providerAccountKey === input.providerAccountKey &&
      candidate.providerMessageId === input.providerMessageId &&
      payloadRecipients(candidate.payload).includes(recipient)
  )
  return fallback.length === 1 ? fallback[0] : null
}

/** Resolve delivery metadata exclusively through the durable outbound outbox. */
export async function resolveDeliveryCorrelation(
  input: DeliveryCorrelationInput
): Promise<{ id: string; conversationId: string } | null> {
  const rows: DeliveryCorrelationCandidate[] = []

  if (input.correlationKey) {
    const primary = await db
      .select({
        messageId: supportOutboundDelivery.messageId,
        conversationId: conversationMessage.conversationId,
        idempotencyKey: supportOutboundDelivery.idempotencyKey,
        provider: supportOutboundDelivery.provider,
        providerAccountKey: supportOutboundDelivery.providerAccountKey,
        providerMessageId: supportOutboundDelivery.providerMessageId,
        payload: supportOutboundDelivery.payload,
      })
      .from(supportOutboundDelivery)
      .innerJoin(conversationMessage, eq(conversationMessage.id, supportOutboundDelivery.messageId))
      .where(eq(supportOutboundDelivery.idempotencyKey, input.correlationKey))
      .limit(1)
    rows.push(...(primary as DeliveryCorrelationCandidate[]))
  }

  if (rows.length === 0 && input.providerMessageId && input.recipient) {
    const fallback = await db
      .select({
        messageId: supportOutboundDelivery.messageId,
        conversationId: conversationMessage.conversationId,
        idempotencyKey: supportOutboundDelivery.idempotencyKey,
        provider: supportOutboundDelivery.provider,
        providerAccountKey: supportOutboundDelivery.providerAccountKey,
        providerMessageId: supportOutboundDelivery.providerMessageId,
        payload: supportOutboundDelivery.payload,
      })
      .from(supportOutboundDelivery)
      .innerJoin(conversationMessage, eq(conversationMessage.id, supportOutboundDelivery.messageId))
      .where(
        and(
          eq(supportOutboundDelivery.provider, input.provider),
          eq(supportOutboundDelivery.providerAccountKey, input.providerAccountKey),
          eq(supportOutboundDelivery.providerMessageId, input.providerMessageId)
        )
      )
    rows.push(...(fallback as DeliveryCorrelationCandidate[]))
  }

  const match = selectDeliveryCorrelationCandidate(input, rows)
  return match ? { id: match.messageId, conversationId: match.conversationId } : null
}

/**
 * Atomically take the oldest claimable delivery: pending, under the attempt
 * cap, and either never leased or its lease has lapsed.
 *
 * `FOR UPDATE SKIP LOCKED` inside the subquery is what lets several worker
 * passes run concurrently without two of them claiming the same row - a
 * locked row is invisible to a concurrent claim rather than making it wait
 * and then reclaim nothing, which a plain `WHERE` would do.
 */
export async function claimNextOutboundDelivery(options: { now?: Date } = {}): Promise<OutboundClaim | null> {
  const now = options.now ?? new Date()
  const leaseExpiresAt = new Date(now.getTime() + OUTBOUND_DELIVERY_CLAIM_LEASE_SECONDS * 1000)
  const driver = getConfiguredChannelDriver()
  const provider = driver?.name ?? getConfiguredChannelProviderName()
  const providerAccountKey = driver?.accountKey ?? ''

  const result = await db.execute<{
    id: string
    message_id: string
    kind: string
    payload: OutboundDeliveryPayload
    idempotency_key: string
    attempt_count: number
    provider: string
    provider_account_key: string
  }>(sql`
    UPDATE support_outbound_delivery
    SET attempt_count = attempt_count + 1,
        lease_expires_at = ${leaseExpiresAt},
        provider = COALESCE(provider, ${provider}),
        provider_account_key = COALESCE(provider_account_key, ${providerAccountKey}),
        updated_at = ${now}
    WHERE id = (
      SELECT id FROM support_outbound_delivery
      WHERE status = 'pending'
        AND attempt_count < ${MAX_DELIVERY_ATTEMPTS}
        AND (lease_expires_at IS NULL OR lease_expires_at < ${now})
        AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
        AND (hold IS NULL OR released_at IS NOT NULL)
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, message_id, kind, payload, idempotency_key, attempt_count, provider, provider_account_key
  `)

  const row = result.rows[0]
  if (!row) return null

  return {
    id: row.id,
    messageId: row.message_id,
    kind: row.kind,
    payload: row.payload,
    idempotencyKey: row.idempotency_key,
    attemptCount: row.attempt_count,
    provider: row.provider,
    providerAccountKey: row.provider_account_key,
  }
}

/**
 * Push the outbox status onto its `supportOutboundDelivery` row and the
 * `conversationMessage` the UI actually reads, in one transaction so the two
 * never observably disagree.
 *
 * SUP-04-10 note: before this, nothing ever updated `conversationMessage.
 * deliveryStatus` past its initial insert-time value - `completeOutboundDelivery`
 * and `failOutboundDelivery` only touched the outbox row. A message would sit
 * at `'pending'` forever regardless of whether it actually sent. The original
 * implementation rationale is retained in the support platform design notes.
 */
async function applyDeliveryOutcome(input: {
  deliveryId: string
  messageId: string
  deliveryPatch: Partial<typeof supportOutboundDelivery.$inferInsert>
  messagePatch: Partial<typeof conversationMessage.$inferInsert>
  attemptCount?: number
  requiredStatus?: string
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const where =
      input.attemptCount !== undefined
        ? and(
            eq(supportOutboundDelivery.id, input.deliveryId),
            eq(supportOutboundDelivery.messageId, input.messageId),
            eq(supportOutboundDelivery.status, 'pending'),
            eq(supportOutboundDelivery.attemptCount, input.attemptCount),
            isNotNull(supportOutboundDelivery.leaseExpiresAt)
          )
        : input.requiredStatus
          ? and(
              eq(supportOutboundDelivery.id, input.deliveryId),
              eq(supportOutboundDelivery.messageId, input.messageId),
              eq(supportOutboundDelivery.status, input.requiredStatus)
            )
          : eq(supportOutboundDelivery.id, input.deliveryId)
    const [updated] = await tx
      .update(supportOutboundDelivery)
      .set(input.deliveryPatch)
      .where(where)
      .returning({ id: supportOutboundDelivery.id })
    if (!updated) return false
    await tx.update(conversationMessage).set(input.messagePatch).where(eq(conversationMessage.id, input.messageId))
    return true
  })
}

/**
 * Notify the thread/list UI that a message's delivery status changed.
 *
 * Fire-and-forget and never throws: a realtime publish failure must not turn
 * a successful (or correctly recorded failed) send into a 500, and nothing
 * here is in the critical path of `deliveryStatus` actually being correct -
 * that already committed before this runs. Looks up `projectId`/`inboxId` fresh
 * because this module only ever has a bare `messageId` to work from.
 *
 * Exported (SUP-04-9): the delivery/bounce webhook endpoint updates
 * `conversationMessage.deliveryStatus` too, via its own path (it has no
 * `supportOutboundDelivery` row to pair the update with - `applyDeliveryOutcome`
 * above is specific to that pairing), but the agent UI needs the same
 * notification either way.
 */
export async function publishDeliveryStatusChanged(messageId: string): Promise<void> {
  try {
    const [row] = await db
      .select({ projectId: conversation.projectId, inboxId: conversation.inboxId, conversationId: conversation.id })
      .from(conversationMessage)
      .innerJoin(conversation, eq(conversationMessage.conversationId, conversation.id))
      .where(eq(conversationMessage.id, messageId))
      .limit(1)
    if (!row) return

    await publishConversationEvent({
      type: 'message.delivery-status',
      projectId: row.projectId,
      inboxId: row.inboxId,
      conversationId: row.conversationId,
      messageId,
    })
  } catch (error) {
    logger.error('Failed to publish delivery status update', {
      messageId,
      error: error instanceof Error ? error.message : error,
    })
  }
}

/**
 * Remember the Message-ID the provider reports a sent message went out
 * under, when it is not the one Veerify generated.
 *
 * SES (behind Frogmail) replaces the Message-ID header, so a customer reply
 * carrying only `In-Reply-To` references an id that is not in
 * `channelMessageId`. Storing the provider's id next to the original lets
 * `resolveThread` match either. A no-op when the ids agree, so providers that
 * keep the Message-ID (Mailgun, Frogmail without a rewrite) store nothing.
 *
 * Returns whether a row changed.
 */
export async function recordProviderChannelMessageId(
  executor: Pick<Tx, 'update'>,
  messageId: string,
  providerChannelMessageId: string | null | undefined
): Promise<boolean> {
  const value = providerChannelMessageId?.trim().replace(/^<|>$/g, '').trim()
  if (!value) return false

  const updated = await executor
    .update(conversationMessage)
    .set({ providerChannelMessageId: value })
    .where(
      and(
        eq(conversationMessage.id, messageId),
        sql`${conversationMessage.channelMessageId} IS DISTINCT FROM ${value}`,
        sql`${conversationMessage.providerChannelMessageId} IS DISTINCT FROM ${value}`
      )
    )
    .returning({ id: conversationMessage.id })
  return updated.length > 0
}

/** Mark a delivery sent. Terminal - never claimed again. */
export async function completeOutboundDelivery(
  id: string,
  messageId: string,
  attemptCount: number,
  diagnostics?: { provider: string; providerAccountKey: string; providerMessageId?: string }
): Promise<boolean> {
  const completed = await applyDeliveryOutcome({
    deliveryId: id,
    messageId,
    attemptCount,
    deliveryPatch: {
      status: 'sent',
      leaseExpiresAt: null,
      nextAttemptAt: null,
      lastError: null,
      ...(diagnostics
        ? {
            provider: diagnostics.provider,
            providerAccountKey: diagnostics.providerAccountKey,
            providerMessageId: diagnostics.providerMessageId ?? null,
          }
        : {}),
      updatedAt: new Date(),
    },
    messagePatch: { deliveryStatus: 'sent', deliveryError: null },
  })
  if (completed && diagnostics?.providerMessageId) {
    // Outside the outcome transaction: the send is already durably recorded,
    // and a later delivery event carries the same id as a second chance.
    try {
      await recordProviderChannelMessageId(db, messageId, diagnostics.providerMessageId)
    } catch (error) {
      logger.error('Failed to record the provider Message-ID of a sent message', {
        messageId,
        error: error instanceof Error ? error.message : error,
      })
    }
  }
  if (completed) {
    // Guarded on `completed`: a worker that lost its lease to a newer attempt
    // must not count a send the newer attempt owns.
    recordSupportMetric('support.delivery.sent', {
      deliveryId: id,
      messageId,
      attemptCount,
      provider: diagnostics?.provider,
      providerAccountKey: diagnostics?.providerAccountKey,
      providerMessageId: diagnostics?.providerMessageId,
    })
    await publishDeliveryStatusChanged(messageId)
  }
  return completed
}

/**
 * Record a failed send attempt.
 *
 * Below `MAX_DELIVERY_ATTEMPTS`, the row stays `pending` with its lease
 * cleared so the next worker pass can reclaim it immediately rather than
 * waiting out the lease. At the cap it becomes terminal `failed` - retrying
 * forever on a permanently-rejecting address is not a retry policy.
 *
 * `conversationMessage.deliveryStatus` mirrors the same pending/failed split:
 * a below-cap failure is not yet visible to the agent as "failed" (it will
 * auto-retry), so only a terminal failure changes `deliveryStatus`. Every
 * owned failure is still published, because the thread shows the retry
 * progress ("attempt n of 5"), and a terminal one notifies the replying agent.
 */
export async function failOutboundDelivery(
  id: string,
  messageId: string,
  error: unknown,
  attemptCount: number,
  deps: {
    now?: Date
    random?: () => number
    /**
     * Fail permanently regardless of the attempt count. For failures retrying
     * cannot fix (sender not authorized): the agent's explicit retry action
     * resets the delivery once the cause is resolved.
     */
    terminal?: boolean
  } = {}
): Promise<boolean> {
  const terminal = deps.terminal === true || attemptCount >= MAX_DELIVERY_ATTEMPTS
  const sanitized = sanitizeDeliveryError(error)
  const now = deps.now ?? new Date()

  const failed = await applyDeliveryOutcome({
    deliveryId: id,
    messageId,
    attemptCount,
    deliveryPatch: {
      status: terminal ? 'failed' : 'pending',
      leaseExpiresAt: null,
      nextAttemptAt: terminal ? null : computeNextAttemptAt(attemptCount, now, deps.random),
      lastError: sanitized,
      updatedAt: now,
    },
    messagePatch: { deliveryStatus: terminal ? 'failed' : 'pending', deliveryError: sanitized },
  })

  if (failed) {
    // Counted on every owned failure, not only terminal ones, so the retry
    // curve is visible. `terminal` separates "will retry" from "gave up";
    // `reason` is the same sanitized short string stored on the row, never
    // the raw provider error.
    recordSupportMetric('support.delivery.failed', {
      deliveryId: id,
      messageId,
      attemptCount,
      terminal,
      // A category, never the provider text: `sanitized` can embed the recipient
      // address, and it is already stored on the delivery row as `lastError`.
      reason: 'send-failed',
    })
  }
  // Every owned failure is published: the thread shows "attempt n of 5" while
  // the outbox retries, not only the final outcome.
  if (failed) await publishDeliveryStatusChanged(messageId)
  if (failed && terminal) await notifyReplyFailed(messageId)
  return failed
}

/**
 * Bring a terminal `failed` delivery back to `pending` with a clean attempt
 * count, so the next worker pass claims it as if newly enqueued.
 *
 * For SUP-04-10's retry action: an agent-initiated retry is a deliberate
 * decision to try again from scratch, not "one more of the same automatic
 * attempts" - resetting `attemptCount` rather than just clearing the lease is
 * what distinguishes it from `failOutboundDelivery`'s own below-the-cap path.
 */
export async function resetOutboundDeliveryForRetry(id: string, messageId: string): Promise<boolean> {
  const reset = await applyDeliveryOutcome({
    deliveryId: id,
    messageId,
    requiredStatus: 'failed',
    deliveryPatch: {
      status: 'pending',
      attemptCount: 0,
      leaseExpiresAt: null,
      nextAttemptAt: new Date(),
      lastError: null,
      updatedAt: new Date(),
    },
    messagePatch: { deliveryStatus: 'pending', deliveryError: null },
  })
  if (reset) {
    await clearReplyFailureNotification(messageId)
    await publishDeliveryStatusChanged(messageId)
  }
  return reset
}

/** Maximum stored error length. Enough to diagnose, short of storing a payload. */
const MAX_ERROR_LENGTH = 500

/**
 * Reduce a delivery failure to a short, storable string. Only the message is
 * kept, matching `sanitizeEventError` in `inbound-events.ts` - never the stack
 * or cause chain, and never the payload itself.
 */
export function sanitizeDeliveryError(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown outbound delivery error'

  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_LENGTH)
}

export type SendEmailFn = (options: SendEmailOptions) => Promise<SendEmailResult>
export type GetObjectFn = (storageKey: string) => Promise<Buffer>

export interface ProcessOutboundDeliveryDeps {
  /**
   * Defaults to the `SUPPORT_SEND_TRANSPORT` choice: the real `sendEmail` over
   * SMTP, or the Mailgun-compatible HTTP API - injectable so tests never touch
   * `useNodeMailer()` or the network.
   */
  sendEmail?: SendEmailFn
  /** Defaults to the real storage provider - injectable so tests never touch disk/S3. */
  getObject?: GetObjectFn
  /** Defaults to canonical attachment rows for the claimed message. */
  getAttachmentSizes?: (messageId: string) => Promise<Array<{ storageKey: string; sizeBytes: number | null }>>
  /** Defaults to `completeOutboundDelivery` - injectable so unit tests never touch the db. */
  onSent?: (
    id: string,
    messageId: string,
    attemptCount: number,
    diagnostics: { provider: string; providerAccountKey: string; providerMessageId?: string }
  ) => Promise<void>
  /** Defaults to `failOutboundDelivery` - injectable so unit tests never touch the db. */
  onFailed?: (
    id: string,
    messageId: string,
    error: unknown,
    attemptCount: number,
    options?: { terminal?: boolean }
  ) => Promise<unknown>
  /**
   * Final sender check (design §4.5). Defaults to the project-scoped policy lookup;
   * injectable so unit tests never touch the db. Return false to fail terminally
   * with `SENDER_DOMAIN_NOT_AUTHORIZED` without calling `sendEmail`.
   */
  authorizeSender?: (claim: OutboundClaim) => Promise<boolean>
  /**
   * Called when the provider itself rejected the sender (SMTP 553 or
   * `sender_not_authorized`). Defaults to suspending the owning project's claim
   * through the poller module; injectable so unit tests never touch the db.
   * Never allowed to fail the delivery bookkeeping.
   */
  onSenderRejected?: (claim: OutboundClaim, reason: string) => Promise<void>
}

/** `lastError` recorded when the final sender check refuses a delivery. */
export const SENDER_DOMAIN_NOT_AUTHORIZED = SENDER_DOMAIN_NOT_AUTHORIZED_MARKER

async function resolveDeliveryProjectId(messageId: string): Promise<string | null> {
  const [owner] = await db
    .select({ projectId: conversation.projectId })
    .from(conversationMessage)
    .innerJoin(conversation, eq(conversation.id, conversationMessage.conversationId))
    .where(eq(conversationMessage.id, messageId))
    .limit(1)
  return owner?.projectId ?? null
}

/**
 * Whether the project that owns this delivery may send as `payload.from`.
 *
 * Always true when the payload has no explicit From, and under the effective
 * `legacy` policy (no claim exists anywhere, so no project's domain can be
 * borrowed). Otherwise the owning project's verdict applies, which also refuses a
 * From on another project's claim. Fails closed when the owning conversation can
 * no longer be found: nobody can then vouch for the sender.
 */
async function defaultAuthorizeSender(claim: OutboundClaim): Promise<boolean> {
  const from = claim.payload.from?.address
  if (!from || (await resolveEffectiveSenderPolicy()) !== 'project') return true

  const projectId = await resolveDeliveryProjectId(claim.messageId)
  if (!projectId) return false

  return isSenderAllowedForProject(projectId, from)
}

/**
 * True when a failed send says the provider refused the sender itself: SMTP
 * 553 (mailbox/sender not allowed), a `sender_not_authorized` response code, or
 * provider text such as Resend's `550 The example.com domain is not verified`
 * and Frogmail's `The sender domain is not verified for this project.` (see
 * `isSenderRefusalText`). Retrying cannot fix these, so they fail terminally.
 */
export function isProviderSenderRejection(response: unknown): boolean {
  const text = response instanceof Error ? response.message : typeof response === 'string' ? response : ''
  return isSenderRefusalText(text) || /(^|[^\w.])553(?=[\s-]|$)/.test(text)
}

async function defaultOnSenderRejected(claim: OutboundClaim, reason: string): Promise<void> {
  const address = claim.payload.from?.address
  if (!address) return
  const projectId = await resolveDeliveryProjectId(claim.messageId)
  if (!projectId) return
  // Dynamic import keeps the poller out of this module's load path.
  const { suspendClaimForSenderRejection } = await import('~/server/utils/sending-domain-poller')
  await suspendClaimForSenderRejection(projectId, address, reason)
}

/**
 * Send one claimed delivery: resolve its attachment storage keys to bytes,
 * call `sendEmail`, and record the outcome.
 *
 * Every dependency is injectable (default: the real implementation) so this
 * is fully unit-testable - `sendEmail` needs Nitro's `useNodeMailer()`
 * auto-import and `getStorageProvider()` needs disk/S3, neither of which
 * exist under plain vitest.
 */
export async function processOutboundDelivery(
  claim: OutboundClaim,
  deps: ProcessOutboundDeliveryDeps = {}
): Promise<{ outcome: 'sent' } | { outcome: 'failed'; error: string }> {
  // This worker only ever runs server-side (Nitro scheduled task or API
  // route); `sendEmail` throws on the client. SUPPORT_SEND_TRANSPORT picks
  // SMTP (the default) or the Mailgun-compatible HTTP API, per send.
  const send = deps.sendEmail ?? createSupportSendEmail(defaultSendEmail as SendEmailFn)
  const getObject = deps.getObject ?? ((key: string) => getStorageProvider().getObject(key))
  const getAttachmentSizes =
    deps.getAttachmentSizes ??
    (async (messageId: string) =>
      db
        .select({ storageKey: conversationAttachment.storageKey, sizeBytes: conversationAttachment.sizeBytes })
        .from(conversationAttachment)
        .where(eq(conversationAttachment.messageId, messageId)))
  const onSent = deps.onSent ?? completeOutboundDelivery
  const onFailed = deps.onFailed ?? failOutboundDelivery
  const authorizeSender = deps.authorizeSender ?? defaultAuthorizeSender
  const onSenderRejected = deps.onSenderRejected ?? defaultOnSenderRejected
  const driver = getConfiguredChannelDriver()

  try {
    // Final check, right before the provider call: it covers code paths that
    // enqueue directly, and domains deleted or suspended while mail was queued.
    if (!(await authorizeSender(claim))) {
      recordSupportMetric('support.sending_domain.blocked', { reason: 'outbox' })
      await onFailed(claim.id, claim.messageId, SENDER_DOMAIN_NOT_AUTHORIZED, claim.attemptCount, { terminal: true })
      return { outcome: 'failed', error: SENDER_DOMAIN_NOT_AUTHORIZED }
    }

    let attachments: EmailAttachment[] | undefined
    if (claim.payload.attachments) {
      const canonical = await getAttachmentSizes(claim.messageId)
      const canonicalByKey = new Map(canonical.map((attachment) => [attachment.storageKey, attachment]))
      const payloadKeys = claim.payload.attachments.map((attachment) => attachment.storageKey)
      const canonicalKeys = canonical.map((attachment) => attachment.storageKey)
      const hasDuplicate = (keys: string[]) => new Set(keys).size !== keys.length
      if (hasDuplicate(payloadKeys) || hasDuplicate(canonicalKeys)) {
        throw new Error('Outbound attachment references are invalid')
      }
      let totalBytes = 0
      for (const attachment of claim.payload.attachments) {
        const row = canonicalByKey.get(attachment.storageKey)
        if (!row || typeof row.sizeBytes !== 'number' || !Number.isSafeInteger(row.sizeBytes) || row.sizeBytes <= 0) {
          throw new Error('Outbound attachment metadata is invalid')
        }
        const sizeBytes = row.sizeBytes
        totalBytes += sizeBytes
      }
      if (canonical.length !== claim.payload.attachments.length) {
        throw new Error('Outbound attachment references are invalid')
      }
      if (totalBytes > SUPPORT_MAX_MESSAGE_ATTACHMENT_BYTES) {
        throw new Error('Outbound attachments exceed the 25 MB per-message limit')
      }
      // The canonical size check completes before the first storage read.
      attachments = await Promise.all(
        claim.payload.attachments.map(async (attachment) => ({
          filename: attachment.filename,
          contentType: attachment.contentType,
          cid: attachment.cid,
          content: await getObject(attachment.storageKey),
        }))
      )
    }

    const result = await send({
      // Over SMTP, support mail uses the primary transport (`SMTP_*`), never
      // the optional dedicated system transport.
      channel: 'support',
      to: claim.payload.to,
      cc: claim.payload.cc,
      subject: claim.payload.subject,
      html: claim.payload.html,
      text: claim.payload.text,
      from: claim.payload.from,
      replyTo: claim.payload.replyTo,
      // SMTP does not provide a portable idempotency API. Carry the durable
      // key as a stable, traceable header alongside the already-stable
      // Message-ID so provider webhooks and support investigations can
      // correlate every retry to one queued delivery.
      headers: {
        ...claim.payload.headers,
        'X-Veerify-Idempotency-Key': claim.idempotencyKey,
        ...(driver?.buildDeliveryCorrelationHeaders(claim.idempotencyKey) ?? {}),
      },
      attachments,
    })

    if (result.accepted) {
      await onSent(claim.id, claim.messageId, claim.attemptCount, {
        provider: claim.provider ?? driver?.name ?? getConfiguredChannelProviderName(),
        providerAccountKey: claim.providerAccountKey ?? driver?.accountKey ?? '',
        providerMessageId: result.providerMessageId,
      })
      return { outcome: 'sent' }
    }

    if (isProviderSenderRejection(result.response)) {
      return await failForSenderRejection(claim, result.response, onFailed, onSenderRejected)
    }

    await onFailed(claim.id, claim.messageId, result.response, claim.attemptCount)
    return { outcome: 'failed', error: sanitizeDeliveryError(result.response) }
  } catch (error) {
    if (isProviderSenderRejection(error)) {
      return await failForSenderRejection(claim, error, onFailed, onSenderRejected)
    }
    await onFailed(claim.id, claim.messageId, error, claim.attemptCount)
    return { outcome: 'failed', error: sanitizeDeliveryError(error) }
  }
}

/**
 * The provider refused the sender: the message was definitely not sent and
 * retrying cannot help, so it fails terminally with the same
 * `SENDER_DOMAIN_NOT_AUTHORIZED` marker as the local check, and the claim is
 * suspended so the next reply is blocked up front.
 */
async function failForSenderRejection(
  claim: OutboundClaim,
  response: unknown,
  onFailed: NonNullable<ProcessOutboundDeliveryDeps['onFailed']>,
  onSenderRejected: NonNullable<ProcessOutboundDeliveryDeps['onSenderRejected']>
): Promise<{ outcome: 'failed'; error: string }> {
  const reason = sanitizeDeliveryError(response)
  logger.warn('Provider rejected the sender of an outbound delivery', {
    deliveryId: claim.id,
    messageId: claim.messageId,
    reason,
  })
  try {
    await onSenderRejected(claim, reason)
  } catch (error) {
    logger.error('Could not suspend the sending domain after a sender rejection', {
      deliveryId: claim.id,
      error: error instanceof Error ? error.message : error,
    })
  }
  await onFailed(claim.id, claim.messageId, SENDER_DOMAIN_NOT_AUTHORIZED, claim.attemptCount, { terminal: true })
  return { outcome: 'failed', error: SENDER_DOMAIN_NOT_AUTHORIZED }
}

/** One worker pass may claim and send at most this many deliveries. */
export const DEFAULT_WORKER_MAX_BATCH = 10

/**
 * Recover deliveries abandoned on their final attempt.
 *
 * `claimNextOutboundDelivery` increments `attempt_count` as it claims, so a
 * worker killed mid-send on the last attempt leaves the row `pending` at the
 * cap. The claim predicate requires `attempt_count < MAX_DELIVERY_ATTEMPTS`, so
 * nothing reclaims it; the message shows as forever-sending in the agent UI, and
 * the manual retry endpoint refuses it because that requires `failed`. Without
 * this sweep the row is recoverable only by hand-written SQL.
 *
 * Marking it terminal `failed` is the honest outcome: the send may or may not
 * have reached the provider, which is exactly what `failed` plus the retry
 * endpoint's duplicate-risk confirmation already communicates.
 */
export async function reapAbandonedOutboundDeliveries(options: { now?: Date } = {}): Promise<number> {
  const now = options.now ?? new Date()

  const abandoned = await db
    .update(supportOutboundDelivery)
    .set({
      status: 'failed',
      leaseExpiresAt: null,
      nextAttemptAt: null,
      lastError: DELIVERY_ABANDONED,
      updatedAt: now,
    })
    .where(
      and(
        eq(supportOutboundDelivery.status, 'pending'),
        gte(supportOutboundDelivery.attemptCount, MAX_DELIVERY_ATTEMPTS),
        isNotNull(supportOutboundDelivery.leaseExpiresAt),
        lt(supportOutboundDelivery.leaseExpiresAt, now)
      )
    )
    .returning({ id: supportOutboundDelivery.id, messageId: supportOutboundDelivery.messageId })

  for (const row of abandoned) {
    await db
      .update(conversationMessage)
      .set({ deliveryStatus: 'failed', deliveryError: DELIVERY_ABANDONED })
      .where(and(eq(conversationMessage.id, row.messageId), eq(conversationMessage.deliveryStatus, 'pending')))
    recordSupportMetric('support.delivery.failed', {
      deliveryId: row.id,
      messageId: row.messageId,
      attemptCount: MAX_DELIVERY_ATTEMPTS,
      terminal: true,
      reason: 'abandoned',
    })
    await publishDeliveryStatusChanged(row.messageId)
    await notifyReplyFailed(row.messageId)
  }

  return abandoned.length
}

export interface RunOutboundDeliveryWorkerDeps {
  /** Defaults to `claimNextOutboundDelivery` - injectable so unit tests never touch the db. */
  claimNext?: () => Promise<OutboundClaim | null>
  /** Defaults to `processOutboundDelivery` - injectable so unit tests never touch the db, storage or SMTP. */
  process?: (claim: OutboundClaim) => ReturnType<typeof processOutboundDelivery>
  /** Upper bound on deliveries claimed in one pass, so a runaway queue cannot make one invocation run forever. */
  maxBatch?: number
  /** Defaults to `reapAbandonedOutboundDeliveries` - injectable so unit tests never touch the db. */
  reap?: () => Promise<number>
  /**
   * Defaults to releasing replies whose Undo hold ended and running their follow-ups
   * (`server/utils/support-reply-hold.ts`) - injectable so unit tests never touch the db.
   */
  releaseHeld?: () => Promise<void>
}

/**
 * Claim and send deliveries until the queue is empty or `maxBatch` is
 * reached, whichever comes first.
 *
 * Bounded on purpose: an unbounded loop under a scheduled trigger risks one
 * invocation running until the platform kills it while newer deliveries pile
 * up behind it. A bounded pass that runs again next tick drains a backlog
 * just as completely, without that failure mode.
 */
export async function runOutboundDeliveryWorker(
  deps: RunOutboundDeliveryWorkerDeps = {}
): Promise<{ processed: number }> {
  const claimNext = deps.claimNext ?? claimNextOutboundDelivery
  const process = deps.process ?? processOutboundDelivery
  const reap = deps.reap ?? reapAbandonedOutboundDeliveries
  const releaseHeld =
    deps.releaseHeld ??
    (async () => {
      // Imported here: releasing runs automation and conversation updates, which import the reply code that imports
      // this module.
      const hold = await import('~/server/utils/support-reply-hold')
      await hold.releaseHeldReplies()
      await hold.runHeldReplyFollowUps()
    })
  const maxBatch = deps.maxBatch ?? DEFAULT_WORKER_MAX_BATCH

  // Before claiming: anything abandoned on its final attempt is invisible to the
  // claim predicate, so it must be settled here or never.
  await reap()
  // Replies whose Undo hold ended become claimable only once released (#38). A failure here leaves them held for the
  // next pass and must not stop other deliveries.
  await releaseHeld().catch((error) => {
    logger.error('Releasing held replies failed', { error: error instanceof Error ? error.message : error })
  })

  let processed = 0
  for (let i = 0; i < maxBatch; i++) {
    const claim = await claimNext()
    if (!claim) break

    await process(claim)
    processed++
  }

  return { processed }
}
