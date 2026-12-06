import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  queries: [] as Array<{ text: string; params: unknown[] }>,
  rowCounts: [] as number[],
}))

vi.mock('~/server/database/drizzle', () => ({
  db: {
    execute: async (query: SQL) => {
      const { sql: text, params } = new PgDialect().sqlToQuery(query)
      state.queries.push({ text, params })
      return { rowCount: state.rowCounts.shift() ?? 0 }
    },
  },
}))

const { pruneStatusHistory } = await import('~/server/services/status/retention')

const NOW = new Date('2026-12-05T12:00:00.000Z')

beforeEach(() => {
  state.queries.length = 0
  state.rowCounts.length = 0
})

describe('pruneStatusHistory', () => {
  it('uses each cutoff, never touches open incidents, and returns the counts', async () => {
    state.rowCounts.push(12, 3, 1)
    await expect(pruneStatusHistory(NOW)).resolves.toEqual({ checks: 12, hours: 3, incidents: 1 })
    expect(state.queries).toHaveLength(3)
    const [checks, hours, incidents] = state.queries
    expect(checks.text).toContain('"status_check" WHERE checked_at <')
    expect(checks.params).toContain('2026-11-28T12:00:00.000Z')
    expect(hours.text).toContain('"status_check_hourly" WHERE hour <')
    expect(hours.params).toContain('2026-09-06T12:00:00.000Z')
    expect(incidents.text).toContain('resolved_at IS NOT NULL AND resolved_at <')
    expect(incidents.params).toContain('2026-09-06T12:00:00.000Z')
  })

  it('keeps deleting while batches are full and stops after a short one', async () => {
    state.rowCounts.push(5000, 5000, 20, 0, 0)
    await expect(pruneStatusHistory(NOW)).resolves.toEqual({ checks: 10020, hours: 0, incidents: 0 })
    expect(state.queries.filter((q) => q.text.includes('"status_check" WHERE'))).toHaveLength(3)
    expect(state.queries).toHaveLength(5)
  })
})
