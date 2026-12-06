/**
 * Newsletter data rights (design §4): erasure and access/portability, and the unconfirmed-signup retention purge.
 */
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import {
  newsletterConsentEvent,
  newsletterList,
  newsletterSubscriber,
  newsletterSubscription,
} from '~/server/database/schema/newsletter'
import { NEWSLETTER_PENDING_RETENTION_DAYS } from '~/lib/newsletter'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Executor = typeof db | Tx

/**
 * Transaction-scoped lock on one address in one workspace. Signups and workspace erasure both take it before
 * reading or writing the suppression, so a signup that passed the suppression check cannot commit after an erasure.
 */
export async function lockWorkspaceEmail(executor: Executor, organizationId: string, emailHash: string) {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`newsletter:${organizationId}:${emailHash}`}, 0))`
  )
}

/**
 * Deletes every newsletter subscriber with this address in the workspace's projects, with their subscriptions
 * and consent history (by cascade). Called from the workspace erase-contact flow, which also keeps a hashed
 * suppression so the address cannot be added again. Returns how many subscriber rows were deleted.
 */
export async function eraseNewsletterSubscribers(
  executor: Executor,
  organizationId: string,
  email: string,
  emailHashes: string[]
): Promise<number> {
  const orgProjects = executor
    .select({ id: project.id })
    .from(project)
    .where(eq(project.organizationId, organizationId))
  const removed = await executor
    .delete(newsletterSubscriber)
    .where(
      and(
        sql`${newsletterSubscriber.projectId} in (${orgProjects})`,
        or(eq(newsletterSubscriber.email, email), inArray(newsletterSubscriber.emailHash, emailHashes))
      )
    )
    .returning({ id: newsletterSubscriber.id })
  return removed.length
}

/** Deletes one subscriber of a project with everything recorded about them. False when not found. */
export async function deleteSubscriber(projectId: string, subscriberId: string): Promise<boolean> {
  const removed = await db
    .delete(newsletterSubscriber)
    .where(and(eq(newsletterSubscriber.id, subscriberId), eq(newsletterSubscriber.projectId, projectId)))
    .returning({ id: newsletterSubscriber.id })
  return removed.length > 0
}

/**
 * Everything stored about one subscriber (GDPR Art. 15 and 20), as returned by the subscriber detail route.
 * The IP hash is never returned; `ipRecorded` says whether one was kept.
 */
export async function exportSubscriber(projectId: string, subscriberId: string) {
  const [subscriber] = await db
    .select()
    .from(newsletterSubscriber)
    .where(and(eq(newsletterSubscriber.id, subscriberId), eq(newsletterSubscriber.projectId, projectId)))
    .limit(1)
  if (!subscriber) return null

  const subscriptions = await db
    .select({
      listId: newsletterSubscription.listId,
      listName: newsletterList.name,
      status: newsletterSubscription.status,
      source: newsletterSubscription.source,
      confirmSentAt: newsletterSubscription.confirmSentAt,
      confirmedAt: newsletterSubscription.confirmedAt,
      unsubscribedAt: newsletterSubscription.unsubscribedAt,
      createdAt: newsletterSubscription.createdAt,
    })
    .from(newsletterSubscription)
    .innerJoin(newsletterList, eq(newsletterList.id, newsletterSubscription.listId))
    .where(eq(newsletterSubscription.subscriberId, subscriber.id))
    .orderBy(asc(newsletterList.name))

  const events = await db
    .select({
      id: newsletterConsentEvent.id,
      listId: newsletterConsentEvent.listId,
      listName: newsletterList.name,
      action: newsletterConsentEvent.action,
      source: newsletterConsentEvent.source,
      sourceDetail: newsletterConsentEvent.sourceDetail,
      consentText: newsletterConsentEvent.consentText,
      consentTextVersion: newsletterConsentEvent.consentTextVersion,
      lawfulBasis: newsletterConsentEvent.lawfulBasis,
      userAgent: newsletterConsentEvent.userAgent,
      ipHash: newsletterConsentEvent.ipHash,
      actorUserId: newsletterConsentEvent.actorUserId,
      apiKeyId: newsletterConsentEvent.apiKeyId,
      occurredAt: newsletterConsentEvent.occurredAt,
    })
    .from(newsletterConsentEvent)
    .innerJoin(newsletterList, eq(newsletterList.id, newsletterConsentEvent.listId))
    .where(eq(newsletterConsentEvent.subscriberId, subscriber.id))
    .orderBy(asc(newsletterConsentEvent.occurredAt))

  return {
    subscriber: {
      id: subscriber.id,
      email: subscriber.email,
      name: subscriber.name,
      locale: subscriber.locale,
      timezone: subscriber.timezone,
      contactId: subscriber.contactId,
      fields: subscriber.fields,
      createdAt: subscriber.createdAt,
      updatedAt: subscriber.updatedAt,
    },
    subscriptions,
    consentHistory: events.map(({ ipHash, ...event }) => ({ ...event, ipRecorded: Boolean(ipHash) })),
  }
}

/**
 * Retention for unconfirmed signups (D15). After the retention period:
 * - A first-time request nobody confirmed is deleted with its consent events, and so is a subscriber left with no
 *   subscription at all.
 * - A request from someone who had unsubscribed before goes back to `unsubscribed`: the withdrawal is the record
 *   that stops a server from attesting consent for them later, so it is kept. Only the abandoned request's own
 *   events (after the unsubscribe) are deleted.
 * Returns the counts.
 */
export async function purgeUnconfirmedSubscriptions(now = new Date()) {
  // `timestamp` columns hold naive UTC (Drizzle writes `toISOString()` without the zone), so compare the same way.
  const naiveUtc = (date: Date) => date.toISOString().replace('T', ' ').replace('Z', '')
  const cutoff = naiveUtc(new Date(now.getTime() - NEWSLETTER_PENDING_RETENTION_DAYS * 86_400_000))
  const reverted = await db.execute<{ subscriptions: number }>(sql`
    with reverted as (
      update newsletter_subscription
      set status = 'unsubscribed', confirm_token_hash = null, confirm_sent_at = null, updated_at = ${naiveUtc(now)}::timestamp
      where status = 'pending' and unsubscribed_at is not null
        and coalesce(confirm_sent_at, updated_at) < ${cutoff}::timestamp
      returning subscriber_id, list_id, unsubscribed_at
    ), events as (
      delete from newsletter_consent_event e
      using reverted r
      where e.subscriber_id = r.subscriber_id and e.list_id = r.list_id
        and e.action = 'requested' and e.occurred_at > r.unsubscribed_at
      returning e.id
    )
    select (select count(*) from reverted)::int as subscriptions
  `)
  const purged = await db.execute<{ subscriptions: number }>(sql`
    with purged as (
      delete from newsletter_subscription
      where status = 'pending' and unsubscribed_at is null
        and coalesce(confirm_sent_at, created_at) < ${cutoff}::timestamp
      returning subscriber_id, list_id
    ), events as (
      delete from newsletter_consent_event e
      using purged p
      where e.subscriber_id = p.subscriber_id and e.list_id = p.list_id
      returning e.id
    )
    select (select count(*) from purged)::int as subscriptions
  `)
  const orphans = await db.execute<{ id: string }>(sql`
    delete from newsletter_subscriber s
    where s.created_at < ${cutoff}::timestamp
      and not exists (select 1 from newsletter_subscription x where x.subscriber_id = s.id)
    returning s.id
  `)
  return {
    subscriptions: Number(purged.rows[0]?.subscriptions ?? 0),
    reverted: Number(reverted.rows[0]?.subscriptions ?? 0),
    subscribers: orphans.rows.length,
  }
}
