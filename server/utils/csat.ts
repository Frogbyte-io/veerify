import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq, gte, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { helpdeskAppliesTo, helpdeskConversationFilter } from './conversation-behaviour'
import { getCsatSurveyTemplate } from '~/lib/email-templates'
import { db } from '~/server/database/drizzle'
import { resolveConversationSender } from '~/server/utils/conversation-sender'
import {
  contact,
  conversation,
  conversationMessage,
  csatResponse,
  csatSurvey,
  supportInbox,
} from '~/server/database/schema/support'
import { onCsatRatingRecorded } from '~/server/services/marketing/reviews/hooks'
import { notHeldForUndo } from '~/server/utils/support-held-replies'
import { enqueueOutboundDelivery } from '~/server/utils/outbound-delivery'
import { publishConversationEvent } from '~/server/utils/support-realtime'
import { createLogger } from '~/server/utils/logger'
import { isSenderAllowedOrRecordBlock } from '~/server/utils/sender-enforcement'

const logger = createLogger('csat')

export const DEFAULT_CSAT_CONTACT_COOLDOWN_MINUTES = 43_200
export const CSAT_COMMENT_WINDOW_MINUTES = 10_080

export type CsatDispatchResult = {
  scanned: number
  sent: number
  skipped: number
}

export function csatRatings(scale: 'csat_5' | 'thumbs' | 'nps_10'): number[] {
  if (scale === 'thumbs') return [1, 2]
  if (scale === 'nps_10') return Array.from({ length: 11 }, (_, index) => index)
  return [1, 2, 3, 4, 5]
}

function csatPublicBaseUrl(): string {
  const configured =
    process.env.NUXT_PUBLIC_SITE_URL ||
    process.env.APP_URL ||
    process.env.SITE_URL ||
    process.env.BETTER_AUTH_URL ||
    (process.env.APP_DASHBOARD_DOMAIN || process.env.APP_DOMAIN
      ? `https://${process.env.APP_DASHBOARD_DOMAIN || process.env.APP_DOMAIN}`
      : '')
  if (!configured) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('CSAT public URL is not configured')
    }
    return 'http://localhost:3000'
  }

  let parsed: URL
  try {
    parsed = new URL(configured)
  } catch {
    throw new Error('CSAT public URL must be an absolute URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('CSAT public URL must use HTTP or HTTPS')
  }
  return configured.replace(/\/$/, '')
}

export function csatRatingUrl(token: string, rating: number): string {
  const path = `/csat/${encodeURIComponent(token)}?rating=${encodeURIComponent(String(rating))}`
  return `${csatPublicBaseUrl()}${path}`
}

export function buildCsatSurveyEmail(input: {
  scale: 'csat_5' | 'thumbs' | 'nps_10'
  question: string
  followUpQuestion?: string | null
  token: string
  contactName?: string | null
}): { subject: string; html: string; text: string } {
  const labels = input.scale === 'thumbs' ? ['Not helpful', 'Helpful'] : csatRatings(input.scale).map(String)
  const links = csatRatings(input.scale).map((rating, index) => ({
    rating,
    label: labels[index],
    url: csatRatingUrl(input.token, rating),
  }))
  return getCsatSurveyTemplate({
    question: input.question,
    followUpQuestion: input.followUpQuestion,
    contactName: input.contactName,
    ratingLinks: links.map(({ label, url }) => ({ label, url })),
  })
}

export function isValidCsatRating(scale: 'csat_5' | 'thumbs' | 'nps_10', rating: number): boolean {
  return csatRatings(scale).includes(rating)
}

export class CsatResponseError extends Error {
  public readonly code: 'not_found' | 'already_rated' | 'comment_closed' | 'invalid_rating'

  constructor(code: 'not_found' | 'already_rated' | 'comment_closed' | 'invalid_rating', message: string) {
    super(message)
    this.name = 'CsatResponseError'
    this.code = code
  }
}

export async function getCsatResponse(token: string) {
  const [row] = await db
    .select({ response: csatResponse, survey: csatSurvey })
    .from(csatResponse)
    .innerJoin(csatSurvey, eq(csatSurvey.id, csatResponse.surveyId))
    .where(eq(csatResponse.token, token))
    .limit(1)
  return row ?? null
}

export async function submitCsatResponse(input: {
  token: string
  rating?: number
  comment?: string
  now?: Date
}): Promise<{ response: typeof csatResponse.$inferSelect; messageId: string }> {
  const row = await getCsatResponse(input.token)
  if (!row) throw new CsatResponseError('not_found', 'CSAT response not found')
  const now = input.now ?? new Date()
  const comment = input.comment?.trim() || null

  if (input.rating !== undefined && !isValidCsatRating(row.response.scale, input.rating)) {
    throw new CsatResponseError('invalid_rating', 'Rating is not valid for this survey scale')
  }

  if (input.rating === undefined) {
    if (!row.response.respondedAt || row.response.comment || !comment) {
      throw new CsatResponseError('comment_closed', 'A follow-up comment is no longer available')
    }
    if (now.getTime() > row.response.respondedAt.getTime() + CSAT_COMMENT_WINDOW_MINUTES * 60_000) {
      throw new CsatResponseError('comment_closed', 'The follow-up comment window has closed')
    }
  } else if (row.response.respondedAt) {
    throw new CsatResponseError('already_rated', 'This CSAT response has already been rated')
  }

  const messageId = randomUUID()
  const response = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(csatResponse)
      .set(
        input.rating !== undefined
          ? { rating: input.rating, comment, respondedAt: now, updatedAt: now }
          : { comment, updatedAt: now }
      )
      .where(
        input.rating !== undefined
          ? and(eq(csatResponse.id, row.response.id), isNull(csatResponse.respondedAt))
          : and(eq(csatResponse.id, row.response.id), isNotNull(csatResponse.respondedAt), isNull(csatResponse.comment))
      )
      .returning()
    if (!updated) {
      throw new CsatResponseError(
        input.rating !== undefined ? 'already_rated' : 'comment_closed',
        input.rating !== undefined
          ? 'This CSAT response has already been rated'
          : 'A follow-up comment is no longer available'
      )
    }

    const ratingText = input.rating === undefined ? '' : ` Rating: ${input.rating}.`
    await tx.insert(conversationMessage).values({
      id: messageId,
      conversationId: updated.conversationId,
      kind: 'activity',
      body: `Customer submitted CSAT feedback.${ratingText}${comment ? ` Comment: ${comment}` : ''}`,
      senderKind: 'system',
      senderContactId: updated.contactId,
      senderUserId: null,
      isPrivate: true,
      deliveryStatus: 'delivered',
      metadata: { type: 'csat_response', responseId: updated.id },
      createdAt: now,
    })
    return updated
  })

  const [conversationRow] = await db
    .select({ projectId: conversation.projectId, inboxId: conversation.inboxId })
    .from(conversation)
    .where(eq(conversation.id, response.conversationId))
    .limit(1)
  if (conversationRow) {
    await publishConversationEvent({
      type: 'message.created',
      projectId: conversationRow.projectId,
      inboxId: conversationRow.inboxId,
      conversationId: response.conversationId,
      messageId,
    })
  }
  // Marketing review requests. Never throws into the CSAT flow.
  if (input.rating !== undefined) await onCsatRatingRecorded(response.id)
  return { response, messageId }
}

function hasCsatOptedOut(attributes: Record<string, unknown> | null | undefined): boolean {
  if (!attributes) return false
  return attributes.csatOptOut === true || attributes.csat_opt_out === true
}

function surveyEventAt(row: {
  sendTrigger: 'on_resolve' | 'on_close'
  resolvedAt: Date | null
  updatedAt: Date
}): Date {
  return row.sendTrigger === 'on_resolve' ? (row.resolvedAt ?? row.updatedAt) : row.updatedAt
}

const triggerStatus = (trigger: 'on_resolve' | 'on_close') => (trigger === 'on_resolve' ? 'resolved' : 'closed')

function surveyDueAt(
  survey: Pick<typeof csatSurvey.$inferSelect, 'sendTrigger' | 'delayMinutes'>,
  row: { resolvedAt: Date | null; updatedAt: Date }
): Date {
  const eventAt = surveyEventAt({
    sendTrigger: survey.sendTrigger,
    resolvedAt: row.resolvedAt,
    updatedAt: row.updatedAt,
  })
  return new Date(eventAt.getTime() + survey.delayMinutes * 60_000)
}

type CsatCandidate = {
  survey: typeof csatSurvey.$inferSelect
  conversation: typeof conversation.$inferSelect
  contact: typeof contact.$inferSelect
  inbox: typeof supportInbox.$inferSelect
}

/** An agent has answered: a reply still held for Undo (#38) may never be sent, so it does not count (#239). */
async function hasAgentReply(conversationId: string, executor: Pick<typeof db, 'select'> = db): Promise<boolean> {
  const [reply] = await executor
    .select({ id: conversationMessage.id })
    .from(conversationMessage)
    .where(
      and(
        eq(conversationMessage.conversationId, conversationId),
        eq(conversationMessage.kind, 'outgoing'),
        eq(conversationMessage.senderKind, 'agent'),
        notHeldForUndo()
      )
    )
    .limit(1)
  return Boolean(reply)
}

async function contactWasRecentlySurveyed(
  contactId: string,
  cooldownMinutes: number,
  now: Date,
  executor: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  const cutoff = new Date(now.getTime() - cooldownMinutes * 60_000)
  const [recent] = await executor
    .select({ id: csatResponse.id })
    .from(csatResponse)
    .where(and(eq(csatResponse.contactId, contactId), gte(csatResponse.sentAt, cutoff)))
    .limit(1)
  return Boolean(recent)
}

async function dispatchCandidate(candidate: CsatCandidate, now: Date): Promise<boolean> {
  // No survey for conversations started on a mail address, or in Spam or Trash.
  if (!helpdeskAppliesTo(candidate.conversation)) return false
  if (!candidate.contact.email) return false
  const recipient = candidate.contact.email
  // Same sender as the agent's replies on this conversation.
  const senderAddress = await resolveConversationSender({
    inboxId: candidate.inbox.id,
    inboxEmailAddress: candidate.inbox.emailAddress,
    mailAddressId: candidate.conversation.mailAddressId,
  })
  if (!senderAddress) return false
  if (hasCsatOptedOut(candidate.contact.attributes)) return false
  if (!(await hasAgentReply(candidate.conversation.id))) return false

  // Same sender rule as an agent reply: no survey from an address this project
  // may not send as. Skipped rather than failed - a survey is optional, and
  // the conversation is picked up again on a later sweep once the domain is
  // verified. No-op under the legacy sender policy.
  if (!(await isSenderAllowedOrRecordBlock(candidate.conversation.projectId, senderAddress, 'csat'))) {
    logger.warn('CSAT survey skipped: sender address is not authorized for this project', {
      inboxId: candidate.inbox.id,
      conversationId: candidate.conversation.id,
    })
    return false
  }

  const cooldown = candidate.survey.contactCooldownMinutes ?? DEFAULT_CSAT_CONTACT_COOLDOWN_MINUTES

  const responseId = randomUUID()
  const messageId = randomUUID()
  const token = randomBytes(32).toString('base64url')
  const email = buildCsatSurveyEmail({
    scale: candidate.survey.scale,
    question: candidate.survey.question,
    followUpQuestion: candidate.survey.followUpQuestion,
    token,
    contactName: candidate.contact.name,
  })
  const created = await db.transaction(async (tx) => {
    // Serialize dispatches for the same contact before checking the cooldown.
    // The check and insert must share this transaction or overlapping workers
    // can both observe the old state and send duplicate surveys.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${candidate.contact.id}, 0))`)
    if (await contactWasRecentlySurveyed(candidate.contact.id, cooldown, now, tx)) return false

    // The sweep read the conversation before this transaction: check it again under its lock, so nothing is queued for
    // one reopened, switched to plain mail or put in Trash since, or resolved again later (its delay starts over).
    const [locked] = await tx
      .select()
      .from(conversation)
      .where(eq(conversation.id, candidate.conversation.id))
      .for('no key update')
    if (!locked || !helpdeskAppliesTo(locked)) return false
    if (locked.status !== triggerStatus(candidate.survey.sendTrigger)) return false
    if (surveyDueAt(candidate.survey, locked) > now) return false
    if (!(await hasAgentReply(locked.id, tx))) return false

    const [response] = await tx
      .insert(csatResponse)
      .values({
        id: responseId,
        surveyId: candidate.survey.id,
        conversationId: candidate.conversation.id,
        contactId: candidate.contact.id,
        agentUserId: locked.assigneeUserId,
        scale: candidate.survey.scale,
        token,
        sentAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: csatResponse.conversationId })
      .returning({ id: csatResponse.id })
    if (!response) return false

    await tx.insert(conversationMessage).values({
      id: messageId,
      conversationId: candidate.conversation.id,
      kind: 'outgoing',
      body: email.text,
      bodyHtml: email.html,
      senderKind: 'system',
      senderContactId: null,
      senderUserId: null,
      isPrivate: false,
      deliveryStatus: 'pending',
      metadata: { type: 'csat_survey', surveyId: candidate.survey.id, responseId },
      createdAt: now,
    })
    await enqueueOutboundDelivery(tx, {
      messageId,
      kind: 'csat',
      idempotencyKey: `csat:${responseId}`,
      payload: {
        to: recipient,
        subject: email.subject,
        html: email.html,
        text: email.text,
        from: { address: senderAddress, name: candidate.inbox.fromName ?? undefined },
      },
    })
    return true
  })

  if (created) {
    await publishConversationEvent({
      type: 'message.created',
      projectId: candidate.conversation.projectId,
      inboxId: candidate.conversation.inboxId,
      conversationId: candidate.conversation.id,
      messageId,
    })
  }
  return created
}

/**
 * Run one bounded CSAT dispatch pass. Candidate selection is deliberately
 * read-only until `dispatchCandidate` claims the conversation through the
 * unique response index, so overlapping scheduler invocations are safe.
 */
export async function runCsatDispatchSweep(input: { now?: Date; limit?: number } = {}): Promise<CsatDispatchResult> {
  const now = input.now ?? new Date()
  const limit = input.limit ?? 250
  const surveys = await db
    .select()
    .from(csatSurvey)
    .where(eq(csatSurvey.isEnabled, true))
    .orderBy(asc(csatSurvey.createdAt), asc(csatSurvey.id))

  let scanned = 0
  let sent = 0
  let skipped = 0
  for (const survey of surveys) {
    if (scanned >= limit) break
    const status = triggerStatus(survey.sendTrigger)
    const candidates = await db
      .select({ conversation, contact, inbox: supportInbox })
      .from(conversation)
      .innerJoin(contact, eq(contact.id, conversation.contactId))
      .innerJoin(supportInbox, eq(supportInbox.id, conversation.inboxId))
      .where(
        and(
          eq(conversation.projectId, survey.projectId),
          eq(conversation.status, status),
          helpdeskConversationFilter(),
          survey.inboxId ? eq(conversation.inboxId, survey.inboxId) : undefined,
          or(lte(conversation.updatedAt, now), lte(conversation.resolvedAt, now))
        )
      )
      .orderBy(asc(conversation.updatedAt), asc(conversation.id))
      .limit(limit - scanned)

    for (const candidate of candidates) {
      scanned += 1
      if (surveyDueAt(survey, candidate.conversation) > now) {
        skipped += 1
        continue
      }
      const didSend = await dispatchCandidate({ survey, ...candidate }, now)
      if (didSend) sent += 1
      else skipped += 1
    }
  }
  return { scanned, sent, skipped }
}
