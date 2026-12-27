import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { marketingRecommendation, type RecommendationStatus } from '~/server/database/schema/marketing'
import { loadRecommendationInputs } from './inputs'
import { OPEN_AGAIN, planRecommendationSync, type RecommendationRow } from './plan'
import { compareRecommendations, evaluateRecommendations, pickWeeklyActions } from './rules'

const DAY_MS = 24 * 60 * 60 * 1000
/** Closed ones listed on the page */
const CLOSED_SHOWN = 20

export interface RecommendationSite {
  id: string
  origin: string
  projectId: string
}

/** Brings the stored recommendations of a site up to date with its data. Writes only what changed. */
export async function syncRecommendations(site: RecommendationSite, now = new Date()): Promise<RecommendationRow[]> {
  const found = evaluateRecommendations(await loadRecommendationInputs(site, now))
  return db.transaction(async (tx) => {
    const ofSite = eq(marketingRecommendation.siteId, site.id)
    // Locked in one order: a decision made meanwhile is either seen here or waits for this
    const rows = await tx
      .select()
      .from(marketingRecommendation)
      .where(ofSite)
      .orderBy(asc(marketingRecommendation.id))
      .for('update')
    const plan = planRecommendationSync(rows, found, now)
    if (plan.inserts.length) {
      await tx
        .insert(marketingRecommendation)
        .values(
          plan.inserts.map((item) => ({ ...item, id: randomUUID(), siteId: site.id, createdAt: now, updatedAt: now }))
        )
        .onConflictDoNothing()
    }
    for (const { id, set } of plan.updates) {
      await tx.update(marketingRecommendation).set(set).where(eq(marketingRecommendation.id, id))
    }
    if (plan.deletes.length) {
      await tx.delete(marketingRecommendation).where(inArray(marketingRecommendation.id, plan.deletes))
    }
    if (!plan.inserts.length && !plan.updates.length && !plan.deletes.length) return rows
    return tx.select().from(marketingRecommendation).where(ofSite)
  })
}

export function serializeRecommendation(row: RecommendationRow) {
  const reworded = row.aiEvidence !== null && row.aiEvidenceFor === row.evidence
  return {
    id: row.id,
    kind: row.rule,
    title: row.title,
    evidence: reworded ? row.aiEvidence! : row.evidence,
    reworded,
    impact: row.impact,
    effort: row.effort,
    actionUrl: row.actionUrl,
    status: row.status,
    snoozedUntil: row.snoozedUntil,
    closedAt: row.closedAt,
    closedBy: row.closedBy,
    measuredAt: row.dataAt,
  }
}

/** Open ones ranked (this week's marked), snoozed ones, and the latest closed. */
export function groupRecommendations(rows: RecommendationRow[], now = new Date()) {
  const open = rows.filter((row) => row.status === 'open').sort(compareRecommendations)
  const isSnoozed = (row: RecommendationRow) => row.snoozedUntil !== null && row.snoozedUntil > now
  const active = open.filter((row) => !isSnoozed(row))
  return {
    active,
    week: pickWeeklyActions(active),
    snoozed: open.filter(isSnoozed),
    closed: rows
      .filter((row) => row.status !== 'open')
      .sort((a, b) => (b.closedAt?.getTime() ?? 0) - (a.closedAt?.getTime() ?? 0))
      .slice(0, CLOSED_SHOWN),
  }
}

export interface RecommendationDecision {
  status: RecommendationStatus
  snoozeDays?: number
}

/** What someone decided. `open` also ends a snooze. Null when the site has no such recommendation. */
export async function decideRecommendation(
  siteId: string,
  id: string,
  decision: RecommendationDecision,
  userId: string,
  now = new Date()
): Promise<RecommendationRow | null> {
  const closed = decision.status !== 'open'
  const [row] = await db
    .update(marketingRecommendation)
    .set({
      ...OPEN_AGAIN,
      status: decision.status,
      updatedByUserId: userId,
      updatedAt: now,
      ...(closed
        ? {
            closedAt: now,
            closedBy: 'user' as const,
            decidedWeight: marketingRecommendation.weight,
            decidedSubjects: marketingRecommendation.subjects,
          }
        : { snoozedUntil: decision.snoozeDays ? new Date(now.getTime() + decision.snoozeDays * DAY_MS) : null }),
    })
    .where(and(eq(marketingRecommendation.id, id), eq(marketingRecommendation.siteId, siteId)))
    .returning()
  return row ?? null
}
