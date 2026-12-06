/**
 * Confirming and leaving lists from links in emails (design §6.1, §4 "easy withdrawal").
 * Nothing changes on GET: mail scanners prefetch links, so every change is a POST from a page button or the
 * RFC 8058 one-click request.
 */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, inArray, lte, ne } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import {
  newsletterConsentEvent,
  newsletterList,
  newsletterSubscriber,
  newsletterSubscription,
  type NewsletterSubscriptionStatus,
} from '~/server/database/schema/newsletter'
import { NEWSLETTER_PENDING_RETENTION_DAYS } from '~/lib/newsletter'
import { hashConfirmToken, hashIp, verifyPreferenceToken } from './tokens'

export interface LinkRequestMeta {
  clientIp?: string | null
  userAgent?: string | null
}

function confirmCutoff(now: Date): Date {
  return new Date(now.getTime() - NEWSLETTER_PENDING_RETENTION_DAYS * 86_400_000)
}

async function pendingByToken(token: string, now: Date) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return []
  return db
    .select({
      subscriberId: newsletterSubscription.subscriberId,
      listId: newsletterSubscription.listId,
      projectId: newsletterSubscription.projectId,
      listName: newsletterList.name,
      listConsentText: newsletterList.consentText,
      listConsentTextVersion: newsletterList.consentTextVersion,
      confirmSentAt: newsletterSubscription.confirmSentAt,
      projectName: project.name,
    })
    .from(newsletterSubscription)
    .innerJoin(newsletterList, eq(newsletterList.id, newsletterSubscription.listId))
    .innerJoin(project, eq(project.id, newsletterSubscription.projectId))
    .where(
      and(
        eq(newsletterSubscription.confirmTokenHash, hashConfirmToken(token)),
        eq(newsletterSubscription.status, 'pending'),
        gt(newsletterSubscription.confirmSentAt, confirmCutoff(now))
      )
    )
}

/** What a confirmation link would confirm, without changing anything. Null for an unknown or expired link. */
export async function previewConfirmation(token: string, now = new Date()) {
  const rows = await pendingByToken(token, now)
  if (!rows.length) return null
  return { projectName: rows[0]!.projectName, lists: rows.map((row) => row.listName) }
}

/**
 * Confirms every pending subscription the token covers. Returns null for an unknown, used or expired link.
 * The consent event keeps the wording from the request the person is confirming, not later edits of the list.
 */
export async function confirmSubscriptions(token: string, meta: LinkRequestMeta = {}, now = new Date()) {
  const rows = await pendingByToken(token, now)
  if (!rows.length) return null
  const subscriberId = rows[0]!.subscriberId
  const tokenHash = hashConfirmToken(token)
  const confirmed: string[] = []

  await db.transaction(async (tx) => {
    for (const row of rows) {
      // Only while the row still carries this token: a resend in between rotates it, and the newer email then
      // stands for the newer request.
      const updated = await tx
        .update(newsletterSubscription)
        .set({ status: 'confirmed', confirmTokenHash: null, confirmedAt: now, updatedAt: now })
        .where(
          and(
            eq(newsletterSubscription.subscriberId, row.subscriberId),
            eq(newsletterSubscription.listId, row.listId),
            eq(newsletterSubscription.status, 'pending'),
            eq(newsletterSubscription.confirmTokenHash, tokenHash),
            gt(newsletterSubscription.confirmSentAt, confirmCutoff(now))
          )
        )
        .returning({ listId: newsletterSubscription.listId })
      // A concurrent click already confirmed it, or the token was rotated: no event.
      if (!updated.length) continue

      // The wording of the latest request made before this email went out.
      const [requested] = await tx
        .select({
          consentText: newsletterConsentEvent.consentText,
          consentTextVersion: newsletterConsentEvent.consentTextVersion,
        })
        .from(newsletterConsentEvent)
        .where(
          and(
            eq(newsletterConsentEvent.subscriberId, row.subscriberId),
            eq(newsletterConsentEvent.listId, row.listId),
            eq(newsletterConsentEvent.action, 'requested'),
            row.confirmSentAt ? lte(newsletterConsentEvent.occurredAt, row.confirmSentAt) : undefined
          )
        )
        .orderBy(desc(newsletterConsentEvent.occurredAt))
        .limit(1)

      await tx.insert(newsletterConsentEvent).values({
        id: randomUUID(),
        projectId: row.projectId,
        subscriberId: row.subscriberId,
        listId: row.listId,
        action: 'confirmed',
        source: 'email_link',
        consentText: requested?.consentText ?? row.listConsentText,
        consentTextVersion: requested ? requested.consentTextVersion : row.listConsentTextVersion,
        ipHash: hashIp(meta.clientIp),
        userAgent: meta.userAgent?.slice(0, 512) ?? null,
        lawfulBasis: 'consent',
        occurredAt: now,
        createdAt: now,
      })
      confirmed.push(row.listName)
    }
  })

  if (!confirmed.length) return null
  return { subscriberId, projectName: rows[0]!.projectName, lists: confirmed }
}

export interface PreferenceView {
  subscriberId: string
  projectId: string
  projectName: string
  /** The list the link was sent for, when it names one the subscriber is still on. */
  linkListId: string | null
  /** The list id signed into the link, even when that list or subscription no longer exists. */
  tokenListId: string | null
  lists: Array<{ listId: string; name: string; status: NewsletterSubscriptionStatus }>
}

/** The subscriber's lists in the link's project. Null for a bad signature or an erased subscriber. */
export async function loadPreferences(token: string): Promise<PreferenceView | null> {
  const parsed = verifyPreferenceToken(token)
  if (!parsed) return null

  const [subscriber] = await db
    .select({ id: newsletterSubscriber.id, projectId: newsletterSubscriber.projectId, projectName: project.name })
    .from(newsletterSubscriber)
    .innerJoin(project, eq(project.id, newsletterSubscriber.projectId))
    .where(eq(newsletterSubscriber.id, parsed.subscriberId))
    .limit(1)
  if (!subscriber) return null

  const lists = await db
    .select({ listId: newsletterList.id, name: newsletterList.name, status: newsletterSubscription.status })
    .from(newsletterSubscription)
    .innerJoin(newsletterList, eq(newsletterList.id, newsletterSubscription.listId))
    .where(eq(newsletterSubscription.subscriberId, subscriber.id))
    .orderBy(newsletterList.name)

  return {
    subscriberId: subscriber.id,
    projectId: subscriber.projectId,
    projectName: subscriber.projectName,
    linkListId: parsed.listId && lists.some((list) => list.listId === parsed.listId) ? parsed.listId : null,
    tokenListId: parsed.listId || null,
    lists,
  }
}

/**
 * Leaves one list, or every list of the project (`'all'`). Pending subscriptions are withdrawn too, so an
 * unconfirmed request cannot be confirmed later. Returns the names of the lists that changed.
 */
export async function unsubscribe(
  view: PreferenceView,
  scope: string | 'all',
  meta: LinkRequestMeta = {},
  now = new Date()
): Promise<string[]> {
  const targets = view.lists.filter(
    (list) => list.status !== 'unsubscribed' && (scope === 'all' || list.listId === scope)
  )
  if (!targets.length) return []

  const changedIds = await db.transaction(async (tx) => {
    const changed = await tx
      .update(newsletterSubscription)
      .set({ status: 'unsubscribed', confirmTokenHash: null, unsubscribedAt: now, updatedAt: now })
      .where(
        and(
          eq(newsletterSubscription.subscriberId, view.subscriberId),
          inArray(
            newsletterSubscription.listId,
            targets.map((list) => list.listId)
          ),
          // A concurrent unsubscribe already recorded its event.
          ne(newsletterSubscription.status, 'unsubscribed')
        )
      )
      .returning({ listId: newsletterSubscription.listId })

    if (changed.length) {
      await tx.insert(newsletterConsentEvent).values(
        changed.map((row) => ({
          id: randomUUID(),
          projectId: view.projectId,
          subscriberId: view.subscriberId,
          listId: row.listId,
          action: 'unsubscribed' as const,
          source: 'email_link' as const,
          sourceDetail: scope === 'all' ? 'Unsubscribed from all lists' : null,
          ipHash: hashIp(meta.clientIp),
          userAgent: meta.userAgent?.slice(0, 512) ?? null,
          occurredAt: now,
          createdAt: now,
        }))
      )
    }
    return new Set(changed.map((row) => row.listId))
  })

  return targets.filter((list) => changedIds.has(list.listId)).map((list) => list.name)
}
