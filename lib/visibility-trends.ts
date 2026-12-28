/** The AI visibility chart and benchmark (#62): how figures are written, and where the lines go. */

export const TREND_METRICS = [
  { id: 'visibility', label: 'Visibility', description: 'Share of answers that name the product.' },
  { id: 'position', label: 'Position', description: 'Average place among the recommended products. 1 is best.' },
  { id: 'shareOfVoice', label: 'Share of voice', description: 'Share of all mentions of you and your competitors.' },
  { id: 'sentiment', label: 'Sentiment', description: 'How favourably answers speak of the product, from 0 to 100.' },
] as const

export type TrendMetric = (typeof TREND_METRICS)[number]['id']

const isShare = (metric: TrendMetric) => metric === 'visibility' || metric === 'shareOfVoice'

export function formatMetric(metric: TrendMetric, value: number | null | undefined): string {
  if (value === null || value === undefined) return '–'
  if (isShare(metric)) return `${Math.round(value * 100)}%`
  return metric === 'position' ? `#${value.toFixed(1)}` : String(Math.round(value))
}

export interface MetricChange {
  text: string
  direction: 'better' | 'worse' | 'same'
}

/** A change as it is shown. What rounds to nothing is no change. A lower position is better. */
export function metricChangeLabel(metric: TrendMetric, change: number | null | undefined): MetricChange | null {
  if (change === null || change === undefined) return null
  const shown = isShare(metric)
    ? Math.round(change * 100)
    : metric === 'position'
      ? Math.round(change * 10) / 10
      : Math.round(change)
  if (!shown) return { text: 'No change', direction: 'same' }
  // A sign on a position reads the wrong way round: "+1" would be a place lost
  const text =
    metric === 'position'
      ? Math.abs(shown).toFixed(1)
      : `${shown > 0 ? '+' : '−'}${Math.abs(shown)}${isShare(metric) ? ' pts' : ''}`
  return {
    text,
    direction: shown > 0 === (metric !== 'position') ? 'better' : 'worse',
  }
}

/** The values at the bottom and the top of the chart. First place is at the top. */
export function trendScale(metric: TrendMetric, values: (number | null)[]): { bottom: number; top: number } {
  const highest = Math.max(0, ...values.filter((value) => value !== null))
  if (metric === 'position') return { bottom: Math.max(3, Math.ceil(highest)), top: 1 }
  if (metric === 'sentiment') return { bottom: 0, top: 100 }
  return { bottom: 0, top: [0.1, 0.25, 0.5].find((step) => highest <= step) ?? 1 }
}

/** Runs of neighbouring weeks that have a value: a line is broken where nothing was measured. */
export function lineSegments(values: (number | null)[]): { index: number; value: number }[][] {
  const segments: { index: number; value: number }[][] = []
  values.forEach((value, index) => {
    if (value === null) return
    if (index > 0 && values[index - 1] !== null) segments.at(-1)!.push({ index, value })
    else segments.push([{ index, value }])
  })
  return segments
}

/** One line per chart colour (`--chart-1` to `--chart-5`); the other series stay in the table. */
export const MAX_TREND_LINES = 5

interface RankedSeries {
  key: string
  total: { visibility: number | null } | null
}

/** The lines shown until someone chooses: the first series, then the most visible ones. */
export function defaultLines(series: RankedSeries[]): string[] {
  const [first, ...others] = series
  if (!first) return []
  const ranked = [...others].sort((a, b) => (b.total?.visibility ?? -1) - (a.total?.visibility ?? -1))
  return [first, ...ranked].slice(0, MAX_TREND_LINES).map((item) => item.key)
}

/** A colour number (0 to 4) per line. A line that was already shown keeps its colour. */
export function assignColors(keys: string[], previous: Record<string, number>): Record<string, number> {
  const shown = keys.slice(0, MAX_TREND_LINES)
  const colors: Record<string, number> = {}
  for (const key of shown) if (Object.hasOwn(previous, key)) colors[key] = previous[key]!
  const used = new Set(Object.values(colors))
  const free = Array.from({ length: MAX_TREND_LINES }, (_, index) => index).filter((index) => !used.has(index))
  for (const key of shown) if (!Object.hasOwn(colors, key)) colors[key] = free.shift()!
  return colors
}

/** `2026-12-14` as "Dec 14". */
export function weekLabel(week: string, withYear = false): string {
  return new Date(`${week}T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  })
}
