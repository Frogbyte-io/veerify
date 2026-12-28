import { describe, expect, it } from 'vitest'
import {
  assignColors,
  defaultLines,
  formatMetric,
  lineSegments,
  metricChangeLabel,
  trendScale,
} from '../lib/visibility-trends'
import {
  BRAND,
  metricChange,
  TrendTotals,
  weekOf,
  weeksOf,
  type MentionCount,
} from '../server/services/marketing/visibility/trend-math'

const at = (day: string) => new Date(`${day}T12:00:00.000Z`)
const run = (id: string, day: string) => ({ id, createdAt: at(day) })
const count = (runId: string, key: string, mentions: number, extra: Partial<MentionCount> = {}): MentionCount => ({
  runId,
  group: '',
  key,
  mentions,
  ranked: 0,
  rankSum: 0,
  scored: 0,
  scoreSum: 0,
  ...extra,
})

describe('weeks', () => {
  it('start on Monday, UTC', () => {
    expect(weekOf(new Date('2026-12-27T23:59:59Z'))).toBe('2026-12-21')
    expect(weekOf(new Date('2026-12-28T00:00:00Z'))).toBe('2026-12-28')
    expect(weekOf(at('2027-01-01'))).toBe('2026-12-28')
  })

  it('include the ones without a run', () => {
    expect(weeksOf([run('b', '2026-12-22'), run('a', '2026-12-02')])).toEqual([
      '2026-11-30',
      '2026-12-07',
      '2026-12-14',
      '2026-12-21',
    ])
    expect(weeksOf([])).toEqual([])
  })
})

describe('TrendTotals', () => {
  const runs = [run('r3', '2026-12-22'), run('r2', '2026-12-08'), run('r1', '2026-12-07')]
  const subjects = [
    { key: BRAND, label: 'Acme', since: null },
    { key: 'old', label: 'Old', since: at('2026-01-01') },
    { key: 'new', label: 'New', since: at('2026-12-20') },
    { key: 'early', label: 'Early', since: at('2026-12-20') },
  ]
  const totals = new TrendTotals(
    runs,
    subjects,
    [
      { runId: 'r1', group: '', answers: 10 },
      { runId: 'r2', group: '', answers: 30 },
      { runId: 'r3', group: '', answers: 10 },
    ],
    [
      count('r1', BRAND, 5, { ranked: 5, rankSum: 5 }),
      count('r2', BRAND, 5, { ranked: 5, rankSum: 15, scored: 2, scoreSum: 150 }),
      // Two names of one competitor
      count('r1', 'old', 2),
      count('r1', 'old', 3),
      count('r2', 'early', 5),
      count('r3', 'new', 4, { scored: 4, scoreSum: 0 }),
    ]
  )
  const weeks = weeksOf(runs)

  it('adds the runs of a week by their answers, not by their averages', () => {
    const [week] = totals.weekly(runs, weeks, BRAND)
    expect(week).toEqual({ answers: 40, visibility: 0.25, position: 2, shareOfVoice: 0.5, sentiment: 75 })
  })

  it('leaves a gap for a week without a run and for figures nobody measured', () => {
    const points = totals.weekly(runs, weeks, BRAND)
    expect(weeks).toEqual(['2026-12-07', '2026-12-14', '2026-12-21'])
    expect(points[1]).toBeNull()
    // Measured and not named: 0 visibility, but no position and no sentiment
    expect(points[2]).toEqual({ answers: 10, visibility: 0, position: null, shareOfVoice: 0, sentiment: null })
  })

  it('keeps a real score of 0', () => {
    expect(totals.metrics([runs[0]!], 'new')).toMatchObject({ visibility: 0.4, shareOfVoice: 1, sentiment: 0 })
  })

  it('does not count runs from before a competitor was added, unless they named it', () => {
    expect(totals.weekly(runs, weeks, 'new').map((point) => point?.visibility ?? null)).toEqual([null, null, 0.4])
    expect(totals.metrics(runs, 'early')).toMatchObject({ answers: 40, visibility: 0.125 })
    expect(totals.metrics(runs, 'old')).toMatchObject({ answers: 50, visibility: 0.1 })
  })

  it('compares two periods, and only what both measured', () => {
    const change = metricChange(totals.metrics([runs[0]!], BRAND), totals.metrics([runs[2]!], BRAND))
    expect(change).toEqual({ visibility: -0.5, position: null, shareOfVoice: -0.5, sentiment: null })
    expect(metricChange(null, null).visibility).toBeNull()
  })
})

describe('lib/visibility-trends', () => {
  it('writes figures and changes', () => {
    expect([formatMetric('visibility', 0.256), formatMetric('position', 2.04), formatMetric('sentiment', 0)]).toEqual([
      '26%',
      '#2.0',
      '0',
    ])
    expect(formatMetric('sentiment', null)).toBe('–')
    expect(metricChangeLabel('visibility', 0.05)).toEqual({ text: '+5 pts', direction: 'better' })
    expect(metricChangeLabel('position', 0.52)).toEqual({ text: '0.5', direction: 'worse' })
    expect(metricChangeLabel('position', -1)).toEqual({ text: '1.0', direction: 'better' })
    expect(metricChangeLabel('sentiment', -0.4)).toEqual({ text: 'No change', direction: 'same' })
    expect(metricChangeLabel('sentiment', null)).toBeNull()
  })

  it('breaks a line where a value is missing', () => {
    const segments = lineSegments([0, 1, null, null, 2, null])
    expect(segments.map((segment) => segment.map((point) => point.index))).toEqual([[0, 1], [4]])
  })

  it('puts first place at the top and fits small shares', () => {
    expect(trendScale('position', [1.5, 4.2, null])).toEqual({ bottom: 5, top: 1 })
    expect(trendScale('visibility', [0.2, null])).toEqual({ bottom: 0, top: 0.25 })
    expect(trendScale('sentiment', [])).toEqual({ bottom: 0, top: 100 })
  })

  it('starts with the brand and the most visible others, five at most', () => {
    const series = ['brand', 'a', 'b', 'c', 'd', 'e'].map((key, i) => ({ key, total: { visibility: i / 10 } }))
    expect(defaultLines(series)).toEqual(['brand', 'e', 'd', 'c', 'b'])
    expect(defaultLines([])).toEqual([])
  })

  it('never recolours a line that stays', () => {
    const before = assignColors(['brand', 'a', 'b'], {})
    expect(before).toEqual({ brand: 0, a: 1, b: 2 })
    expect(assignColors(['brand', 'b', 'c'], before)).toEqual({ brand: 0, b: 2, c: 1 })
  })
})
