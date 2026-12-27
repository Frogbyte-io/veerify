/** How stored recommendations follow the data and what people decided. Pure. */

import type { marketingRecommendation } from '~/server/database/schema/marketing'
import { RECOMMENDATION_RULES, type Recommendation } from './rules'

export type RecommendationRow = typeof marketingRecommendation.$inferSelect
type Change = Partial<typeof marketingRecommendation.$inferInsert>

const DAY_MS = 24 * 60 * 60 * 1000
const SETTLE_DAYS = new Map(RECOMMENDATION_RULES.map((rule) => [rule.id, rule.settleDays]))

const CONTENT = [
  'rule',
  'title',
  'evidence',
  'impact',
  'effort',
  'confidence',
  'actionUrl',
  'weight',
  'subjects',
  'dataAt',
] as const

export const OPEN_AGAIN = {
  status: 'open',
  snoozedUntil: null,
  decidedWeight: null,
  decidedSubjects: null,
  closedAt: null,
  closedBy: null,
  updatedByUserId: null,
} as const satisfies Change

/** A dismissed problem that doubled, or got something new in it, is a new question. */
export function changedMaterially(row: RecommendationRow, item: Recommendation): boolean {
  if (row.decidedWeight !== null && item.weight >= row.decidedWeight * 2) return true
  const known = new Set(row.decidedSubjects ?? [])
  return item.subjects.some((subject) => !known.has(subject))
}

function returns(row: RecommendationRow, item: Recommendation): boolean {
  if (row.status === 'dismissed') return changedMaterially(row, item)
  if (row.status !== 'done') return false
  if (row.closedBy === 'data' || !row.closedAt) return true
  // Someone did it: only data measured after it had time to work says it did not help
  const settled = row.closedAt.getTime() + (SETTLE_DAYS.get(item.rule) ?? 0) * DAY_MS
  return item.dataAt.getTime() > settled
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  return Array.isArray(a) ? JSON.stringify(a) === JSON.stringify(b) : a === b
}

export function planRecommendationSync(
  rows: RecommendationRow[],
  found: { items: Recommendation[]; unknownRules: Set<string> },
  now: Date
) {
  const byKey = new Map(found.items.map((item) => [item.key, item]))
  const known = new Set(rows.map((row) => row.key))
  const updates: { id: string; set: Change }[] = []
  const deletes: string[] = []

  for (const row of rows) {
    const item = byKey.get(row.key)
    if (item) {
      const set: Change = Object.fromEntries(
        CONTENT.filter((field) => !same(row[field], item[field])).map((field) => [field, item[field]])
      )
      if (returns(row, item)) Object.assign(set, OPEN_AGAIN)
      if (Object.keys(set).length) updates.push({ id: row.id, set: { ...set, updatedAt: now } })
    } else if (row.status === 'open') {
      // Without data nobody knows whether it is solved, so it only leaves the list
      if (found.unknownRules.has(row.rule)) deletes.push(row.id)
      else
        updates.push({
          id: row.id,
          set: { status: 'done', closedAt: now, closedBy: 'data', snoozedUntil: null, updatedAt: now },
        })
    }
  }
  return { inserts: found.items.filter((item) => !known.has(item.key)), updates, deletes }
}
