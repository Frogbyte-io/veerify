/**
 * Adding people to newsletter lists (design §6). Every entry point (server API, browser endpoint, public site
 * box, dashboard) goes through `subscribe`, so the consent and double opt-in rules live in one place:
 *
 * - A suppressed address (workspace `marketing_email_suppression`) is accepted silently and never stored.
 * - New subscriptions are `pending` and get a confirmation email, unless the server API attests consent the
 *   website already collected (D4). Re-subscribing after an unsubscribe always needs confirmation.
 * - Every change writes a consent event carrying the wording the person agreed to.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { marketingEmailSuppression } from '~/server/database/schema/marketing'
import {
  newsletterConsentEvent,
  newsletterList,
  newsletterSubscriber,
  newsletterSubscription,
  type NewsletterConsentAction,
  type NewsletterSource,
  type NewsletterSubscriptionStatus,
} from '~/server/database/schema/newsletter'
import { contact } from '~/server/database/schema/support'
import { sendNewsletterConfirmationEmail } from '~/lib/email'
import { isValidFormEmail } from '~/lib/support-forms'
import {
  isValidTimezone,
  NEWSLETTER_CONFIRM_RESEND_MINUTES,
  NEWSLETTER_LIMITS,
  NEWSLETTER_PENDING_RETENTION_DAYS,
} from '~/lib/newsletter'
import { hashEmail, hashEmailCandidates, normalizeMarketingEmail } from '~/server/utils/marketing-email-hash'
import { isUniqueViolation } from '~/server/utils/support-errors'
import { createLogger } from '~/server/utils/logger'
import { createPreferenceToken, generateConfirmToken, hashIp } from './tokens'
import { lockWorkspaceEmail } from './privacy'
import type { NewsletterListRow, ProjectRow } from './lists'

const logger = createLogger('newsletter')

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Executor = typeof db | Tx

export interface SubscribeInput {
  project: Pick<ProjectRow, 'id' | 'name' | 'organizationId'>
  /** Lists of this project; deduplicated by id. */
  lists: NewsletterListRow[]
  email: string
  name?: string | null
  locale?: string | null
  timezone?: string | null
  fields?: Record<string, string> | null
  source: NewsletterSource
  /** Page URL, key prefix or note shown in the consent history. */
  sourceDetail?: string | null
  clientIp?: string | null
  userAgent?: string | null
  apiKeyId?: string | null
  actorUserId?: string | null
  /** Server API only: the website already collected consent, so the subscription starts confirmed. */
  attestation?: { consentText: string | null; occurredAt: Date } | null
  /**
   * The consent text version the person was shown, per list id. A list whose wording changed since is refused
   * with `ConsentTextChangedError`, so the consent history never records wording nobody saw.
   */
  consentVersions?: Record<string, number> | null
  /**
   * Return before the confirmation email is handed to the transport (anonymous entry points), so response times
   * do not reveal whether an email was sent for the address.
   */
  sendInBackground?: boolean
}

/** Thrown when `consentVersions` names a version that is no longer the list's current wording. */
export class ConsentTextChangedError extends Error {
  constructor(public readonly listIds: string[]) {
    super('The consent text of a list changed')
    this.name = 'ConsentTextChangedError'
  }
}

/**
 * Sources whose caller is authenticated (server key, dashboard member, import). Only these may change the profile
 * of a subscriber who already confirmed; an anonymous signup proves nothing about who owns the address.
 */
const TRUSTED_PROFILE_SOURCES: ReadonlySet<NewsletterSource> = new Set(['api', 'admin', 'import'])

export interface SubscribeResult {
  /** Null when the address is suppressed and nothing was stored. */
  subscriberId: string | null
  suppressed: boolean
  lists: Array<{ listId: string; status: NewsletterSubscriptionStatus }>
  /** A confirmation email was requested for at least one list (and accepted by the transport when `confirmationSent`). */
  confirmationRequired: boolean
  confirmationSent: boolean
}

export interface SubscribeDeps {
  sendConfirmation?: typeof sendNewsletterConfirmationEmail
  now?: () => Date
}

export function appBaseUrl(): string {
  return (process.env.BETTER_AUTH_URL || 'http://localhost:3000').trim().replace(/\/+$/, '')
}

export function confirmUrl(token: string): string {
  return `${appBaseUrl()}/api/newsletter/confirm/${encodeURIComponent(token)}`
}

/** The subscriber's preference page: leave one list or all, no login. */
export function preferencesUrl(subscriberId: string, listId: string | null = null): string {
  return `${appBaseUrl()}/api/newsletter/u/${encodeURIComponent(createPreferenceToken(subscriberId, listId))}`
}

/** Null when the address is not one we would mail. */
export function normalizeSubscriberEmail(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const email = normalizeMarketingEmail(raw)
  return isValidFormEmail(email) ? email : null
}

function cleanText(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed ? trimmed.slice(0, max) : null
}

function cleanFields(fields: Record<string, string> | null | undefined): Record<string, string> | null {
  if (!fields) return null
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(fields).slice(0, NEWSLETTER_LIMITS.customFields)) {
    const cleanKey = cleanText(key, NEWSLETTER_LIMITS.customFieldKeyLength)
    const cleanValue = cleanText(String(value ?? ''), NEWSLETTER_LIMITS.customFieldValueLength)
    if (cleanKey && cleanValue) out[cleanKey] = cleanValue
  }
  return Object.keys(out).length ? out : null
}

/** True when the workspace has suppressed this address (unsubscribe from all, complaint, bounce or erasure). */
export async function isEmailSuppressed(organizationId: string, email: string, executor: Executor = db) {
  const [row] = await executor
    .select({ email: marketingEmailSuppression.email })
    .from(marketingEmailSuppression)
    .where(
      and(
        eq(marketingEmailSuppression.organizationId, organizationId),
        or(
          eq(marketingEmailSuppression.email, email),
          inArray(marketingEmailSuppression.emailHash, hashEmailCandidates(email))
        )
      )
    )
    .limit(1)
  return Boolean(row)
}

async function upsertSubscriber(
  tx: Tx,
  input: {
    projectId: string
    email: string
    name: string | null
    locale: string | null
    timezone: string | null
    fields: Record<string, string> | null
    trusted: boolean
    now: Date
  }
): Promise<string> {
  const hashes = hashEmailCandidates(input.email)
  const [existing] = await tx
    .select({ id: newsletterSubscriber.id, fields: newsletterSubscriber.fields })
    .from(newsletterSubscriber)
    .where(and(eq(newsletterSubscriber.projectId, input.projectId), inArray(newsletterSubscriber.emailHash, hashes)))
    .limit(1)

  if (existing) {
    if (!input.trusted) {
      // An anonymous signup must not rewrite the profile of someone who already confirmed their address.
      const [confirmed] = await tx
        .select({ listId: newsletterSubscription.listId })
        .from(newsletterSubscription)
        .where(
          and(eq(newsletterSubscription.subscriberId, existing.id), eq(newsletterSubscription.status, 'confirmed'))
        )
        .limit(1)
      if (confirmed) return existing.id
    }
    // Only what this request provides is updated; a signup without a name keeps the stored one.
    const changes: Partial<typeof newsletterSubscriber.$inferInsert> = { updatedAt: input.now }
    if (input.name) changes.name = input.name
    if (input.locale) changes.locale = input.locale
    if (input.timezone) changes.timezone = input.timezone
    if (input.fields) changes.fields = { ...(existing.fields ?? {}), ...input.fields }
    await tx.update(newsletterSubscriber).set(changes).where(eq(newsletterSubscriber.id, existing.id))
    return existing.id
  }

  const [linked] = await tx
    .select({ id: contact.id })
    .from(contact)
    .where(and(eq(contact.projectId, input.projectId), sql`lower(${contact.email}) = ${input.email}`))
    .limit(1)

  const id = randomUUID()
  await tx.insert(newsletterSubscriber).values({
    id,
    projectId: input.projectId,
    email: input.email,
    emailHash: hashEmail(input.email),
    name: input.name,
    locale: input.locale,
    timezone: input.timezone,
    contactId: linked?.id ?? null,
    fields: input.fields ?? {},
    createdAt: input.now,
    updatedAt: input.now,
  })
  return id
}

export async function subscribe(input: SubscribeInput, deps: SubscribeDeps = {}): Promise<SubscribeResult> {
  const now = (deps.now ?? (() => new Date()))()
  const email = normalizeSubscriberEmail(input.email)
  if (!email) throw new Error('subscribe: invalid email')

  const lists = [...new Map(input.lists.map((list) => [list.id, list])).values()]
  if (!lists.length) throw new Error('subscribe: no lists')
  if (lists.some((list) => list.projectId !== input.project.id)) throw new Error('subscribe: list outside project')

  const name = cleanText(input.name, NEWSLETTER_LIMITS.subscriberNameLength)
  const locale = cleanText(input.locale, NEWSLETTER_LIMITS.localeLength)
  const timezone = input.timezone && isValidTimezone(input.timezone) ? input.timezone : null
  const fields = cleanFields(input.fields)
  const ipHash = hashIp(input.clientIp)
  const userAgent = cleanText(input.userAgent, 512)
  const sourceDetail = cleanText(input.sourceDetail, 2048)
  const resendBefore = new Date(now.getTime() - NEWSLETTER_CONFIRM_RESEND_MINUTES * 60_000)
  const suppressedResult: SubscribeResult = {
    subscriberId: null,
    suppressed: true,
    lists: [],
    confirmationRequired: false,
    confirmationSent: false,
  }

  const run = () =>
    db.transaction(async (tx) => {
      // Serialises with workspace erasure of the same address, so a signup cannot recreate an erased person.
      await lockWorkspaceEmail(tx, input.project.organizationId, hashEmail(email))
      if (await isEmailSuppressed(input.project.organizationId, email, tx)) return null

      // The wording recorded is the list's wording now, read under a share lock so an edit cannot slip in between.
      const current = await tx
        .select({
          id: newsletterList.id,
          consentText: newsletterList.consentText,
          consentTextVersion: newsletterList.consentTextVersion,
        })
        .from(newsletterList)
        .where(
          inArray(
            newsletterList.id,
            lists.map((list) => list.id)
          )
        )
        .for('share')
      const wording = new Map(current.map((row) => [row.id, row]))
      if (input.consentVersions) {
        const stale = lists
          .filter((list) => {
            const seen = input.consentVersions![list.id]
            return seen !== undefined && seen !== wording.get(list.id)?.consentTextVersion
          })
          .map((list) => list.id)
        if (stale.length) throw new ConsentTextChangedError(stale)
      }

      const subscriberId = await upsertSubscriber(tx, {
        projectId: input.project.id,
        email,
        name,
        locale,
        timezone,
        fields,
        trusted: TRUSTED_PROFILE_SOURCES.has(input.source),
        now,
      })

      // Row locks: an unsubscribe or confirmation of these rows waits for this signup, or this signup sees it.
      const existingRows = await tx
        .select()
        .from(newsletterSubscription)
        .where(eq(newsletterSubscription.subscriberId, subscriberId))
        .for('update')
      const existingByList = new Map(existingRows.map((row) => [row.listId, row]))

      const statuses: SubscribeResult['lists'] = []
      const requested: NewsletterListRow[] = []
      const events: Array<typeof newsletterConsentEvent.$inferInsert> = []

      const event = (
        list: NewsletterListRow,
        action: NewsletterConsentAction,
        overrides: Partial<typeof newsletterConsentEvent.$inferInsert> = {}
      ) =>
        events.push({
          id: randomUUID(),
          projectId: input.project.id,
          subscriberId,
          listId: list.id,
          action,
          source: input.source,
          sourceDetail,
          consentText: wording.get(list.id)?.consentText ?? list.consentText,
          consentTextVersion: wording.get(list.id)?.consentTextVersion ?? list.consentTextVersion,
          ipHash,
          userAgent,
          apiKeyId: input.apiKeyId ?? null,
          actorUserId: input.actorUserId ?? null,
          lawfulBasis: 'consent',
          occurredAt: now,
          createdAt: now,
          ...overrides,
        })

      for (const list of lists) {
        const existing = existingByList.get(list.id)
        // Attestation never overrides an earlier unsubscribe: the person must confirm again themselves.
        const canAttest = Boolean(input.attestation) && !existing?.unsubscribedAt

        if (existing?.status === 'confirmed') {
          statuses.push({ listId: list.id, status: 'confirmed' })
          continue
        }

        if (canAttest) {
          const attestedText = cleanText(input.attestation!.consentText, NEWSLETTER_LIMITS.consentTextLength)
          const values = {
            status: 'confirmed' as const,
            confirmTokenHash: null,
            confirmedAt: now,
            updatedAt: now,
          }
          if (existing) {
            await tx
              .update(newsletterSubscription)
              .set(values)
              .where(
                and(eq(newsletterSubscription.subscriberId, subscriberId), eq(newsletterSubscription.listId, list.id))
              )
          } else {
            await tx.insert(newsletterSubscription).values({
              subscriberId,
              listId: list.id,
              projectId: input.project.id,
              source: input.source,
              createdAt: now,
              ...values,
            })
          }
          event(list, 'api_attested', {
            consentText: attestedText ?? wording.get(list.id)?.consentText ?? list.consentText,
            consentTextVersion: attestedText ? null : (wording.get(list.id)?.consentTextVersion ?? null),
            occurredAt: input.attestation!.occurredAt,
          })
          statuses.push({ listId: list.id, status: 'confirmed' })
          continue
        }

        statuses.push({ listId: list.id, status: 'pending' })
        if (existing?.status === 'pending' && existing.confirmSentAt && existing.confirmSentAt > resendBefore) {
          // Asked again within minutes: the email already sent for this list covers it.
          continue
        }
        if (existing) {
          await tx
            .update(newsletterSubscription)
            .set({ status: 'pending', updatedAt: now })
            .where(
              and(eq(newsletterSubscription.subscriberId, subscriberId), eq(newsletterSubscription.listId, list.id))
            )
        } else {
          await tx.insert(newsletterSubscription).values({
            subscriberId,
            listId: list.id,
            projectId: input.project.id,
            status: 'pending',
            source: input.source,
            createdAt: now,
            updatedAt: now,
          })
        }
        event(list, 'requested')
        requested.push(list)
      }
      if (events.length) await tx.insert(newsletterConsentEvent).values(events)

      // One token per request, for the lists this request asked for. Links already sent for other pending lists keep
      // working, and the email shows exactly the wording the `requested` events above recorded.
      let token: string | null = null
      if (requested.length) {
        const generated = generateConfirmToken()
        token = generated.token
        await tx
          .update(newsletterSubscription)
          .set({ confirmTokenHash: generated.tokenHash, confirmSentAt: now })
          .where(
            and(
              eq(newsletterSubscription.subscriberId, subscriberId),
              inArray(
                newsletterSubscription.listId,
                requested.map((list) => list.id)
              )
            )
          )
      }
      const mailLists = requested.map((list) => ({
        name: list.name,
        consentText: wording.get(list.id)?.consentText ?? list.consentText,
      }))

      return { subscriberId, statuses, requested, token, mailLists }
    })

  let outcome: Awaited<ReturnType<typeof run>>
  try {
    outcome = await run()
  } catch (error) {
    // Two first-time signups for the same address raced on the unique index: the retry finds the winner's row.
    if (!isUniqueViolation(error)) throw error
    outcome = await run()
  }
  if (!outcome) return suppressedResult

  const mail = { token: outcome.token, lists: outcome.mailLists }
  const sendConfirmation = async (): Promise<boolean> => {
    if (!mail.token || !mail.lists.length) return false
    try {
      // Erased or suppressed after the signup committed: do not mail them.
      if (await isEmailSuppressed(input.project.organizationId, email)) return false
      const send = deps.sendConfirmation ?? sendNewsletterConfirmationEmail
      const result = await send({
        to: email,
        fromName: input.project.name,
        projectName: input.project.name,
        lists: mail.lists,
        confirmUrl: confirmUrl(mail.token),
        preferencesUrl: preferencesUrl(outcome.subscriberId),
        expiresInDays: NEWSLETTER_PENDING_RETENTION_DAYS,
      })
      const accepted = !(result instanceof Response) && result.accepted
      if (!accepted) logger.warn('Newsletter confirmation email was not accepted', { projectId: input.project.id })
      return accepted
    } catch (error) {
      logger.error('Failed to send newsletter confirmation email', {
        projectId: input.project.id,
        error: error instanceof Error ? error.message : error,
      })
      return false
    }
  }

  let confirmationSent = false
  if (input.sendInBackground) void sendConfirmation()
  else confirmationSent = await sendConfirmation()

  return {
    subscriberId: outcome.subscriberId,
    suppressed: false,
    lists: outcome.statuses,
    confirmationRequired: outcome.requested.length > 0,
    confirmationSent,
  }
}
