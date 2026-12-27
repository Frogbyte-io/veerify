/**
 * Writes an agent reply (`outgoing`, sent by email) or an internal note to a conversation: the one path behind
 * `POST /api/support/conversations/{id}/messages` and the OAuth connection's inbox tools (`server/mcp/connection/`).
 * The caller authorizes first (`requireConversationAccess`) and passes the conversation row.
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm'
import { createConsola } from 'consola'
import { createError } from 'h3'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { AuthSession } from '~/server/utils/auth-middleware'
import { publishConversationEvent } from '~/server/utils/support-realtime'
import { db } from '~/server/database/drizzle'
import {
  resolveConversationSender,
  resolveSendFromAddress,
  SEND_FROM_REJECTION_MESSAGES,
} from '~/server/utils/conversation-sender'
import {
  announceConversationUpdated,
  applyBehaviourSwitch,
  planBehaviourSwitch,
  updateConversation,
  type BehaviourSwitchPlan,
  type PreviousConversationStatus,
} from '~/server/utils/conversation-update'
import {
  contact,
  conversation,
  conversationMessage,
  conversationParticipant,
  supportInbox,
} from '~/server/database/schema/support'
import { emailDomain, parseReferences } from '~/server/services/support-channels/types'
import { buildOutgoingReply } from '~/server/utils/outbound-reply'
import { runOutboundDeliveryWorker } from '~/server/utils/outbound-delivery'
import { notHeldForUndo } from '~/server/utils/support-held-replies'

import { UNDO_SEND_MS } from '~/lib/support-undo-send'
import { isSenderAllowedForProject } from '~/server/utils/sender-enforcement'
import { triggerAutomationEvent } from '~/server/utils/automation-engine'
import { assertMacroFits, loadMacro, macroPatch, resolveMacro } from '~/server/utils/support-macros'
import type { ResolvedSupportMacro } from '~/lib/support-macros'
import {
  commitMessageWithAttachments,
  markAttachmentCleanupRequired,
  reserveAttachmentFinalization,
  type AttachmentFinalizationReservation,
} from '~/server/utils/support-attachment-finalization'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Released replies' follow-ups (`support-reply-hold.ts`, imported lazily: it imports the conversation updates). */
async function runReplyFollowUps() {
  const { runHeldReplyFollowUps } = await import('~/server/utils/support-reply-hold')
  return runHeldReplyFollowUps()
}

const RELEASE_PASSES = 5

/**
 * Send replies whose hold ends in `ms` right after it (the per-minute pass is the fallback), then run their follow-ups
 * (rules, a macro, a resolve) in their own pass, never ahead of sending. `count`: how many replies wait, as one pass
 * takes a limited number.
 */
export function scheduleReplyRelease(ms: number, count = 1): void {
  const run = async () => {
    for (let pass = 0; pass < (count > 1 ? RELEASE_PASSES : 1); pass++) {
      const { processed } = await runOutboundDeliveryWorker()
      if (!processed) break
    }
    for (let pass = 0; pass < (count > 1 ? RELEASE_PASSES : 1); pass++) {
      if (!(await runReplyFollowUps())) break
    }
  }
  setTimeout(() => {
    void run().catch((error) => {
      logger.error('Sending held replies failed', { error: error instanceof Error ? error.message : error })
    })
  }, ms + 1000).unref?.()
}

const logger = createConsola().withTag('veerify').withTag('support-outbound')

// Attachment metadata is server-owned by the upload session and is never
// accepted again at message creation time.
const attachmentSchema = z
  .object({
    uploadId: z.string().min(1),
  })
  .strict()

export const conversationReplySchema = z
  .object({
    kind: z.enum(['outgoing', 'note']),
    body: z.string().trim().min(1).max(50000),
    bodyHtml: z.string().max(200000).optional(),
    attachments: z.array(attachmentSchema).max(10).optional(),
    fromAddressId: z.string().min(1).optional(),
    behaviour: z.enum(['mail', 'helpdesk']).optional(),
    resolve: z.boolean().optional(),
    /** The macro this reply came from (#41): its other changes are made once the reply is sent. */
    macroId: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    // These only mean something for a reply a customer receives.
    if (value.kind === 'note') {
      for (const field of ['fromAddressId', 'behaviour', 'resolve', 'macroId'] as const) {
        if (value[field] !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `A note cannot set ${field} - it is never sent`,
          })
        }
      }
    }

    // A note has no external recipient, so an attached file would be
    // silently dropped rather than sent - reject rather than let that
    // surprise whoever builds the composer UI.
    if (value.kind === 'note' && value.attachments && value.attachments.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['attachments'],
        message: 'A note cannot have attachments - it is never sent',
      })
    }

    const uploadIds = (value.attachments ?? []).map((attachment) => attachment.uploadId)
    if (new Set(uploadIds).size !== uploadIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['attachments'],
        message: 'Duplicate attachment upload ids are not allowed',
      })
    }
  })

export type ConversationReplyInput = z.infer<typeof conversationReplySchema>

/** Who wrote a message through a connected app (OAuth grant), recorded on the message and in the activity. */
export type ConversationReplyVia = { grantId: string; appName: string }

export interface CreateConversationReplyParams {
  existing: typeof conversation.$inferSelect
  actor: AuthSession['user']
  body: ConversationReplyInput
  /** Set when a connected app (e.g. a ChatGPT dot) writes the message on the user's behalf. */
  sentVia?: ConversationReplyVia
  /** Extra message metadata (merged under `sentVia`). */
  metadata?: Record<string, unknown>
  /** Runs first in the commit transaction; throwing aborts the message (nothing is sent). */
  beforeMessage?: (tx: Tx, outgoing: ReturnType<typeof buildOutgoingReply> | null) => Promise<void>
  /** Runs last in the commit transaction (after the message, activity and outbox writes); throwing aborts it. */
  beforeCommit?: () => void
  /** Write no `message_created` automation event (a connected app's suggested reply must not run workspace rules). */
  skipAutomation?: boolean
  /** Hold the reply for Undo (#38): only a person replying in the Inbox can undo, so only that route sets it. */
  holdForUndo?: boolean
  /**
   * One of many replies sent by a macro (#41), which the caller already worked out: the caller schedules the release
   * (`scheduleReplyRelease`) and tells new assignees (`assignedTo`), once for all of them.
   */
  bulkMacro?: ResolvedSupportMacro
}

async function recordAppMessageActivity(
  tx: Tx,
  conversationId: string,
  kind: 'outgoing' | 'note',
  via: ConversationReplyVia,
  actor: { id: string; name: string }
) {
  const what = kind === 'outgoing' ? 'Reply sent' : 'Note added'
  await tx.insert(conversationMessage).values({
    id: randomUUID(),
    conversationId,
    kind: 'activity',
    body: `${what} by ${via.appName} on behalf of ${actor.name}`,
    senderKind: 'system',
    senderUserId: actor.id,
    isPrivate: true,
    metadata: { sentVia: { kind: 'oauth_app', ...via } },
    createdAt: new Date(),
  })
}

export async function createConversationReply(params: CreateConversationReplyParams): Promise<{
  message: typeof conversationMessage.$inferSelect
  resolved: boolean
  /** A reply held for Undo (#38): when its hold ends (database clock) and how long that was from the commit. */
  undoUntil?: string
  undoMs?: number
  /** Who the macro gave the conversation to, when it did so at once (not held). */
  assignedTo?: string | null
}> {
  const { actor, body, existing, sentVia } = params
  const session = { user: actor }
  const conversationId = existing.id

  const isPrivate = body.kind === 'note'
  const isOutgoing = body.kind === 'outgoing'
  let macro = params.bulkMacro ?? null
  if (!macro && isOutgoing && body.macroId) {
    const row = await loadMacro(body.macroId)
    assertMacroFits(row, existing)
    macro = await resolveMacro(row, actor.id)
  }
  const newMessageId = randomUUID()
  let reservation: AttachmentFinalizationReservation[] = []

  // Everything the outbox payload needs, resolved before the transaction so
  // a failure here (no sending address) never leaves a half-written message.
  let outgoing: ReturnType<typeof buildOutgoingReply> | null = null
  // The type switch the reply asks for, applied in the commit transaction.
  let behaviourSwitch: BehaviourSwitchPlan | null = null
  const switchTime = new Date()

  if (isOutgoing) {
    const [inbox] = await db.select().from(supportInbox).where(eq(supportInbox.id, existing.inboxId)).limit(1)
    // An address the agent picked, when it qualifies; otherwise the address
    // the conversation arrived on when it is one of the project's verified
    // addresses, otherwise the inbox's sending address.
    let chosenAddress: string | null = null
    if (body.fromAddressId) {
      const chosen = await resolveSendFromAddress(body.fromAddressId, existing.inboxId)
      if (!chosen.ok) {
        throw createError({
          statusCode: 400,
          statusMessage: 'Bad Request',
          data: createErrorResponse(ErrorCode.VALIDATION_ERROR, SEND_FROM_REJECTION_MESSAGES[chosen.reason]),
        })
      }
      chosenAddress = chosen.address
    }
    const senderAddress =
      chosenAddress ??
      (inbox
        ? await resolveConversationSender({
            inboxId: inbox.id,
            inboxEmailAddress: inbox.emailAddress,
            mailAddressId: existing.mailAddressId,
          })
        : null)

    // Settings surfaces this before an agent gets here (SUP-04-6); this is
    // the backstop for the case that slipped through - failing loudly here
    // beats silently queuing a delivery that can never send.
    if (!inbox || !senderAddress) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(ErrorCode.CONFLICT, 'This inbox has no sending address configured'),
      })
    }

    // Project sender policy (design §4.5). Checked before anything is reserved or
    // written so a blocked reply leaves no half-finished state. Never blocks
    // under the legacy policy.
    if (!(await isSenderAllowedForProject(existing.projectId, senderAddress))) {
      const senderDomain = emailDomain(senderAddress) ?? senderAddress
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(
          'SENDER_NOT_VERIFIED',
          `Replies from ${senderAddress} are blocked until ${senderDomain} is verified in Project settings → Email`
        ),
      })
    }

    const [contactRow] = await db.select().from(contact).where(eq(contact.id, existing.contactId)).limit(1)

    // `contact.email` is nullable in the schema (future channels identify by
    // other means) - for this email-only stage, a contact with no email is a
    // real, reachable state that must not silently become `to: ''`.
    if (!contactRow?.email) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(ErrorCode.CONFLICT, 'This conversation contact has no email address'),
      })
    }

    const ccParticipants = await db
      .select({ contactId: conversationParticipant.contactId })
      .from(conversationParticipant)
      .where(and(eq(conversationParticipant.conversationId, conversationId), eq(conversationParticipant.role, 'cc')))

    const ccContactIds = ccParticipants.map((p) => p.contactId).filter((id): id is string => id !== null)
    const ccContacts =
      ccContactIds.length > 0 ? await db.select().from(contact).where(inArray(contact.id, ccContactIds)) : []

    const [previousMessage] = await db
      .select()
      .from(conversationMessage)
      .where(
        and(
          eq(conversationMessage.conversationId, conversationId),
          inArray(conversationMessage.kind, ['incoming', 'outgoing']),
          isNotNull(conversationMessage.channelMessageId),
          // A reply still held for Undo may never be sent: never quote it or thread on it.
          notHeldForUndo()
        )
      )
      .orderBy(desc(conversationMessage.createdAt))
      .limit(1)

    if (body.behaviour) behaviourSwitch = await planBehaviourSwitch(existing, body.behaviour, switchTime)

    // Reserve only after every request-time prerequisite above has passed.
    // This prevents an inbox/contact/threading conflict from leaving an
    // otherwise valid upload stranded in `finalizing`.
    reservation = await reserveAttachmentFinalization({
      uploadIds: (body.attachments ?? []).map((attachment) => attachment.uploadId),
      conversationId,
      userId: session.user.id,
    })

    const domain = emailDomain(senderAddress) ?? emailDomain(process.env.MAIL_FROM ?? '') ?? 'localhost'

    try {
      outgoing = buildOutgoingReply({
        inbox: { emailAddress: senderAddress, fromName: inbox.fromName, signature: inbox.signature },
        contact: { email: contactRow.email, name: contactRow.name },
        cc: ccContacts.filter((c) => c.email).map((c) => ({ email: c.email as string })),
        subject: existing.subject ?? '(no subject)',
        agentBody: body.body,
        agentBodyHtml: body.bodyHtml ?? null,
        previous: previousMessage
          ? {
              channelMessageId: previousMessage.channelMessageId as string,
              references: parseReferences(
                (previousMessage.channelHeaders as Record<string, string> | null)?.references ?? null
              ),
              fromName:
                previousMessage.senderKind === 'contact'
                  ? (contactRow.name ?? contactRow.email ?? 'Customer')
                  : (inbox.fromName ?? 'Support Project'),
              sentAt: previousMessage.createdAt,
              body: previousMessage.body ?? '',
              bodyHtml: previousMessage.bodyHtml,
            }
          : null,
        newMessageId,
        domain,
        attachments: reservation.map((attachment) => ({
          filename: attachment.fileName,
          contentType: attachment.storedContentType,
          storageKey: attachment.finalStorageKey,
        })),
      })
    } catch (error) {
      await markAttachmentCleanupRequired(reservation, error)
      throw error
    }
  }

  // Held for Undo (#38): only a reply from the Inbox without attachments. A held reply's type switch waits for the
  // release too (`server/utils/support-reply-hold.ts`), like everything else it changes.
  const willHold = Boolean(params.holdForUndo && isOutgoing && reservation.length === 0)
  const deferredBehaviour = willHold && behaviourSwitch ? body.behaviour : undefined
  if (deferredBehaviour) behaviourSwitch = null
  const { undo, ...created } = await commitMessageWithAttachments({
    reservation,
    conversationId,
    userId: session.user.id,
    existingConversation: existing,
    outgoing,
    beforeMessage: async (tx) => {
      await params.beforeMessage?.(tx, outgoing)
      if (behaviourSwitch) {
        await applyBehaviourSwitch(tx, existing, behaviourSwitch as BehaviourSwitchPlan, session.user.id, switchTime)
      }
      if (sentVia) await recordAppMessageActivity(tx, conversationId, body.kind, sentVia, actor)
    },
    beforeCommit: params.beforeCommit,
    holdForUndo:
      params.holdForUndo && isOutgoing
        ? {
            ms: UNDO_SEND_MS,
            resolve: Boolean(body.resolve),
            automation: !params.skipAutomation,
            ...(deferredBehaviour ? { behaviour: deferredBehaviour } : {}),
            ...(macro ? { macro } : {}),
          }
        : undefined,
    skipClaim: macro !== null && 'assigneeUserId' in macro.patch,
    message: {
      id: newMessageId,
      kind: body.kind,
      body: body.body,
      bodyHtml: body.bodyHtml ?? null,
      isPrivate,
      channelMessageId: outgoing?.channelMessageId ?? null,
      inReplyTo: outgoing?.inReplyTo ?? null,
      channelHeaders: outgoing?.referencesForStorage ? { references: outgoing.referencesForStorage } : null,
      deliveryStatus: isOutgoing ? 'pending' : 'delivered',
      ...(sentVia || params.metadata
        ? { metadata: { ...params.metadata, ...(sentVia ? { sentVia: { kind: 'oauth_app', ...sentVia } } : {}) } }
        : {}),
    },
  })

  // Published after the transaction commits, never inside it - the agent UI
  // must not wait on SMTP (design.md). A held reply is published when it is released: until then only its author
  // sees it, and the author's page reloads the thread itself.
  if (!undo) {
    await publishConversationEvent({
      type: 'message.created',
      projectId: existing.projectId,
      inboxId: existing.inboxId,
      conversationId,
      messageId: created.id,
    })
  }
  // Off the response path: its rules may call webhooks, and a held reply's Undo window is already running.
  if (behaviourSwitch && !body.resolve) {
    void announceConversationUpdated(existing, session.user.id).catch((error) => {
      logger.error('Announcing the type switch failed', { error: error instanceof Error ? error.message : error })
    })
  }
  // A reply held for Undo (#38) runs its rules and its resolve when the hold is released
  // (`server/utils/support-reply-hold.ts`), so neither acts on a reply its author takes back.
  const held = Boolean(undo)
  if (!params.skipAutomation && !held) {
    await triggerAutomationEvent({
      conversationId,
      trigger: 'message_created',
      actorUserId: session.user.id,
      messageId: created.id,
    })
  }

  // Resolve after the reply is committed, through the same path as a PATCH. The
  // reply is already sent, so a failure here is logged rather than turned into
  // an error a client would answer by sending the reply again.
  let resolved = false
  let previous: PreviousConversationStatus | null = null
  let assignedTo: string | null = null
  if (isOutgoing && (body.resolve || macro) && !held) {
    try {
      const [fresh] = await db.select().from(conversation).where(eq(conversation.id, conversationId)).limit(1)
      if (fresh) {
        const result = await updateConversation({
          existing: fresh,
          patch: macroPatch(macro, body.resolve),
          actor: session.user,
          notifyAssignee: !params.bulkMacro,
          ...(macro ? { macro, tags: { add: macro.addTagIds } } : {}),
        })
        resolved = Boolean(body.resolve) && result.changed && result.previous.status !== 'resolved'
        previous = result.previous
        assignedTo = result.assignedTo
      }
    } catch (error) {
      logger.error('Changing the conversation after a reply failed', {
        error: error instanceof Error ? error.message : error,
      })
    }
  }

  // Fire-and-forget: the response must not wait on SMTP either. The outbox
  // row is the durable copy - if this invocation dies before the worker
  // finishes, the row is still there, `pending`, for the scheduler's next
  // recurring pass to claim.
  if (isOutgoing) {
    if (!undo) {
      runOutboundDeliveryWorker().catch((error) => {
        logger.error('Outbound delivery worker pass failed', {
          error: error instanceof Error ? error.message : error,
        })
      })
    } else if (!params.bulkMacro) scheduleReplyRelease(undo.undoMs)
  }

  return {
    message: created,
    resolved,
    // What the resolve replaced, for its Undo.
    ...(resolved && previous ? { previous } : {}),
    ...(params.bulkMacro ? { assignedTo } : {}),
    ...(undo ? { undoUntil: undo.undoUntil.toISOString(), undoMs: undo.undoMs } : {}),
  }
}
