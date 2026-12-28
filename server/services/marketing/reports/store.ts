/** The report email's schedule and recipients, and the share links, of one site (#64). */

import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import {
  marketingEmailSuppression,
  marketingReportLink,
  marketingReportRecipient,
  marketingReportSchedule,
  marketingSite,
  type MarketingReportFrequency,
} from '~/server/database/schema/marketing'
import { isMarketingOn } from '~/server/services/marketing/mentions/store'
import { writeSuppression } from '~/server/services/marketing/privacy'
import { lockWorkspaceEmail } from '~/server/services/newsletter/privacy'
import { hashEmail, hashEmailCandidates, normalizeMarketingEmail } from '~/server/utils/marketing-email-hash'
import type { ProjectRow } from '~/server/utils/project-access'
import { listProjectMembers } from '~/server/utils/project-summary'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { nextSendTime } from './period'
import { createReportToken, verifyReportToken } from './tokens'

export const MAX_REPORT_RECIPIENTS = 20
export const MAX_REPORT_LINKS = 20
export const LINK_DAYS = [7, 30, 90, 365] as const
/** Expired links are listed this long, then deleted */
const EXPIRED_LINK_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

function conflict(message: string): never {
  throw createError({
    statusCode: 409,
    statusMessage: 'Conflict',
    data: createErrorResponse(ErrorCode.CONFLICT, message),
  })
}

function appUrl(path: string): string {
  return new URL(path, process.env.BETTER_AUTH_URL || 'http://localhost:3000').toString()
}

/** Which of these normalized addresses may not be mailed by the workspace. */
async function suppressedAmong(organizationId: string, emails: string[]): Promise<Set<string>> {
  if (!emails.length) return new Set()
  const hashes = new Map(emails.flatMap((email) => hashEmailCandidates(email).map((hash) => [hash, email] as const)))
  const rows = await db
    .select({ email: marketingEmailSuppression.email, emailHash: marketingEmailSuppression.emailHash })
    .from(marketingEmailSuppression)
    .where(
      and(
        eq(marketingEmailSuppression.organizationId, organizationId),
        or(
          inArray(marketingEmailSuppression.email, emails),
          inArray(marketingEmailSuppression.emailHash, [...hashes.keys()])
        )
      )
    )
  return new Set(rows.map((row) => (row.emailHash && hashes.get(row.emailHash)) || row.email))
}

function recipientRows(siteId: string) {
  return db
    .select()
    .from(marketingReportRecipient)
    .where(eq(marketingReportRecipient.siteId, siteId))
    .orderBy(asc(marketingReportRecipient.createdAt), asc(marketingReportRecipient.id))
}

/**
 * Everyone on the list with why they may not get the report. People are looked up now, so someone who lost access to
 * the project gets nothing and a changed account address is followed.
 */
async function resolveRecipients(proj: ProjectRow, siteId: string) {
  const [rows, people] = await Promise.all([recipientRows(siteId), listProjectMembers(proj)])
  const byId = new Map(people.map((person) => [person.userId, person]))
  const suppressed = await suppressedAmong(
    proj.organizationId,
    rows.flatMap((row) => (row.email ? [row.email] : []))
  )
  const recipients = rows.map((row) => {
    const person = row.userId ? byId.get(row.userId) : undefined
    const blocked = row.unsubscribedAt !== null || (row.email !== null && suppressed.has(row.email))
    return {
      id: row.id,
      userId: row.userId,
      name: person?.name ?? null,
      email: row.email ?? person?.email ?? null,
      status: blocked
        ? ('unsubscribed' as const)
        : row.userId && !person
          ? ('no_access' as const)
          : ('active' as const),
    }
  })
  return { recipients, people }
}

/** The addresses to mail, each once. */
export async function activeRecipients(proj: ProjectRow, siteId: string) {
  const { recipients } = await resolveRecipients(proj, siteId)
  const seen = new Set<string>()
  return recipients.flatMap(({ id, userId, email, status }) => {
    if (status !== 'active' || !email) return []
    const address = normalizeMarketingEmail(email)
    if (seen.has(address)) return []
    seen.add(address)
    return [{ id, email, isMember: userId !== null }]
  })
}

function serializeLink(link: typeof marketingReportLink.$inferSelect, now: Date) {
  const expired = link.expiresAt <= now
  return {
    id: link.id,
    name: link.name,
    expiresAt: link.expiresAt,
    createdAt: link.createdAt,
    expired,
    url: expired ? null : appUrl(`/marketing-report/${createReportToken('share', link.id)}`),
  }
}

async function loadSchedule(siteId: string, now: Date) {
  const [row] = await db.select().from(marketingReportSchedule).where(eq(marketingReportSchedule.siteId, siteId))
  const frequency = row?.frequency ?? 'weekly'
  const enabled = row?.enabled ?? false
  return { enabled, frequency, nextSendAt: enabled ? nextSendTime(frequency, now) : null }
}

/** Members see whether a report is sent; who gets it and the links are for project admins. */
export async function loadReportSettings(proj: ProjectRow, siteId: string, canManage: boolean, now = new Date()) {
  const schedule = await loadSchedule(siteId, now)
  if (!canManage) return { canManage, schedule, recipients: null, people: null, links: null }
  const [{ recipients, people }, links] = await Promise.all([
    resolveRecipients(proj, siteId),
    db
      .select()
      .from(marketingReportLink)
      .where(eq(marketingReportLink.siteId, siteId))
      .orderBy(desc(marketingReportLink.createdAt), desc(marketingReportLink.id)),
  ])
  return {
    canManage,
    schedule,
    recipients,
    people: people.map(({ userId, name, email }) => ({ userId, name, email })),
    links: links.map((link) => serializeLink(link, now)),
  }
}

export async function saveSchedule(
  siteId: string,
  input: { enabled: boolean; frequency: MarketingReportFrequency },
  now = new Date()
) {
  await db.transaction(async (tx) => {
    const [known] = await tx
      .select()
      .from(marketingReportSchedule)
      .where(eq(marketingReportSchedule.siteId, siteId))
      .for('update')
    // Turning it on or changing how often starts with the next report, not one that is already due
    const continues = known?.enabled && input.enabled && known.frequency === input.frequency
    const set = { ...input, startsAt: continues ? known.startsAt : now, updatedAt: now }
    await tx
      .insert(marketingReportSchedule)
      .values({ siteId, ...set, createdAt: now })
      .onConflictDoUpdate({ target: marketingReportSchedule.siteId, set })
  })
  return loadSchedule(siteId, now)
}

export async function addRecipient(
  proj: ProjectRow,
  siteId: string,
  input: { userId: string } | { email: string },
  actorUserId: string
): Promise<string> {
  const people = await listProjectMembers(proj)
  const email = 'email' in input ? normalizeMarketingEmail(input.email) : null
  // An address of someone in the project is that person, so the report follows their access
  const person = people.find((item) =>
    'userId' in input ? item.userId === input.userId : normalizeMarketingEmail(item.email) === email
  )
  if ('userId' in input && !person) conflict('This person cannot open the project')
  if (!person && (await suppressedAmong(proj.organizationId, [email!])).size) {
    conflict('This address has unsubscribed from emails of your workspace')
  }

  return db.transaction(async (tx) => {
    // Two adds at once count one after the other
    await tx.select({ id: marketingSite.id }).from(marketingSite).where(eq(marketingSite.id, siteId)).for('update')
    const ofSite = eq(marketingReportRecipient.siteId, siteId)
    const [known] = await tx
      .select()
      .from(marketingReportRecipient)
      .where(
        and(
          ofSite,
          person ? eq(marketingReportRecipient.userId, person.userId) : eq(marketingReportRecipient.email, email!)
        )
      )
    if (known) {
      if (!known.unsubscribedAt) return known.id
      if (known.userId !== actorUserId) conflict('This person unsubscribed. Only they can turn the report on again')
      await tx
        .update(marketingReportRecipient)
        .set({ unsubscribedAt: null })
        .where(eq(marketingReportRecipient.id, known.id))
      return known.id
    }
    const [total] = await tx.select({ n: count() }).from(marketingReportRecipient).where(ofSite)
    if ((total?.n ?? 0) >= MAX_REPORT_RECIPIENTS) {
      conflict(`A report goes to at most ${MAX_REPORT_RECIPIENTS} people. Remove someone first`)
    }
    const id = randomUUID()
    await tx
      .insert(marketingReportRecipient)
      .values({ id, siteId, ...(person ? { userId: person.userId } : { email: email! }) })
    return id
  })
}

/** False when the site has no such recipient. The row of a person who unsubscribed stays: it is what keeps them off. */
export async function removeRecipient(siteId: string, id: string): Promise<boolean> {
  const mine = and(eq(marketingReportRecipient.id, id), eq(marketingReportRecipient.siteId, siteId))
  const removed = await db
    .delete(marketingReportRecipient)
    .where(and(mine, or(isNull(marketingReportRecipient.unsubscribedAt), isNull(marketingReportRecipient.userId))))
    .returning({ id: marketingReportRecipient.id })
  if (removed.length) return true
  const [kept] = await db.select({ id: marketingReportRecipient.id }).from(marketingReportRecipient).where(mine)
  if (kept) conflict('This person unsubscribed and gets no reports')
  return false
}

export interface UnsubscribeTarget {
  /** Null when the recipient was removed since the email */
  productName: string | null
  unsubscribe: () => Promise<void>
}

/** Who an unsubscribe link is for, or null when the link is not one of ours. */
export async function findUnsubscribeTarget(token: string): Promise<UnsubscribeTarget | null> {
  const id = verifyReportToken('unsubscribe', token)
  if (!id) return null
  const [row] = await db
    .select({ email: marketingReportRecipient.email, name: project.name, organizationId: project.organizationId })
    .from(marketingReportRecipient)
    .innerJoin(marketingSite, eq(marketingSite.id, marketingReportRecipient.siteId))
    .innerJoin(project, eq(project.id, marketingSite.projectId))
    .where(eq(marketingReportRecipient.id, id))
  if (!row) return { productName: null, unsubscribe: async () => {} }
  const { email, organizationId } = row
  return {
    productName: row.name,
    unsubscribe: () =>
      db.transaction(async (tx) => {
        // Like review requests, an outside address is not mailed by any project of the workspace again
        if (email) {
          const emailHash = hashEmail(email)
          await lockWorkspaceEmail(tx, organizationId, emailHash)
          await writeSuppression(tx, { organizationId, email, emailHash })
        }
        await tx
          .update(marketingReportRecipient)
          .set({ unsubscribedAt: new Date() })
          .where(and(eq(marketingReportRecipient.id, id), isNull(marketingReportRecipient.unsubscribedAt)))
      }),
  }
}

export function unsubscribeUrl(recipientId: string): string {
  return appUrl(`/api/marketing/reports/unsubscribe/${createReportToken('unsubscribe', recipientId)}`)
}

export async function createLink(
  siteId: string,
  input: { name: string; days: number },
  userId: string,
  now = new Date()
) {
  return db.transaction(async (tx) => {
    await tx.select({ id: marketingSite.id }).from(marketingSite).where(eq(marketingSite.id, siteId)).for('update')
    const [open] = await tx
      .select({ n: count() })
      .from(marketingReportLink)
      .where(and(eq(marketingReportLink.siteId, siteId), gt(marketingReportLink.expiresAt, now)))
    if ((open?.n ?? 0) >= MAX_REPORT_LINKS) {
      conflict(`You can have at most ${MAX_REPORT_LINKS} links. Revoke one first`)
    }
    const [link] = await tx
      .insert(marketingReportLink)
      .values({
        id: randomUUID(),
        siteId,
        name: input.name,
        expiresAt: new Date(now.getTime() + input.days * DAY_MS),
        createdByUserId: userId,
        createdAt: now,
      })
      .returning()
    return serializeLink(link!, now)
  })
}

/** Deleting the row is what makes the link stop working. */
export async function revokeLink(siteId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(marketingReportLink)
    .where(and(eq(marketingReportLink.id, id), eq(marketingReportLink.siteId, siteId)))
    .returning({ id: marketingReportLink.id })
  return rows.length > 0
}

/** The site behind a share link, or null: not ours, revoked, expired, or Marketing is off for the project. */
export async function findSharedSite(token: string, now = new Date()) {
  const id = verifyReportToken('share', token)
  if (!id) return null
  const [row] = await db
    .select({
      siteId: marketingSite.id,
      origin: marketingSite.origin,
      expiresAt: marketingReportLink.expiresAt,
      productName: project.name,
      projectSettings: project.settings,
    })
    .from(marketingReportLink)
    .innerJoin(marketingSite, eq(marketingSite.id, marketingReportLink.siteId))
    .innerJoin(project, eq(project.id, marketingSite.projectId))
    .where(and(eq(marketingReportLink.id, id), gt(marketingReportLink.expiresAt, now)))
  return row && isMarketingOn(row) ? row : null
}

export async function deleteExpiredLinks(now = new Date()): Promise<number> {
  const rows = await db
    .delete(marketingReportLink)
    .where(lt(marketingReportLink.expiresAt, new Date(now.getTime() - EXPIRED_LINK_DAYS * DAY_MS)))
    .returning({ id: marketingReportLink.id })
  return rows.length
}
