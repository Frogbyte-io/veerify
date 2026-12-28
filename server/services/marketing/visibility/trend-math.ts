/**
 * Adds up AI visibility answers per brand or competitor (#62), for the weekly trend and the competitor benchmark.
 * Pure: `trends.ts` loads the counts, one row per run. A figure nobody measured is null (a gap in the chart), never 0.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

export const BRAND = 'brand'
/** The only group when the answers are not split */
export const ALL = ''

export interface TrendRun {
  id: string
  createdAt: Date
}

/** The brand, or a tracked competitor by its term id. */
export interface TrendSubject {
  key: string
  label: string
  /** When a competitor was added: earlier runs did not look for it */
  since: Date | null
}

/** Analysed answers of one run in one group (an engine or a tag). */
export interface AnsweredCount {
  runId: string
  group: string
  answers: number
}

/** The answers of one run and group that name one subject. */
export interface MentionCount {
  runId: string
  group: string
  key: string
  mentions: number
  ranked: number
  rankSum: number
  scored: number
  scoreSum: number
}

export interface TrendMetrics {
  /** Analysed answers the figures come from */
  answers: number
  /** Share of the answers that name the subject, 0 to 1 */
  visibility: number | null
  /** Average place among the recommended products, 1 is first */
  position: number | null
  /** Share of all mentions of the brand and its tracked competitors, 0 to 1 */
  shareOfVoice: number | null
  /** 0 to 100 */
  sentiment: number | null
}

export const METRICS = ['visibility', 'position', 'shareOfVoice', 'sentiment'] as const

/** Monday 00:00 UTC of the week, as `YYYY-MM-DD`. */
export function weekOf(date: Date): string {
  const day = Math.floor(date.getTime() / DAY_MS)
  // 1970-01-01 was a Thursday
  return new Date((day - ((day + 3) % 7)) * DAY_MS).toISOString().slice(0, 10)
}

/** Every week between the first and the last run, also the ones without a run. */
export function weeksOf(runs: TrendRun[]): string[] {
  if (!runs.length) return []
  const times = runs.map((run) => Date.parse(weekOf(run.createdAt)))
  const last = Math.max(...times)
  const weeks: string[] = []
  for (let time = Math.min(...times); time <= last; time += WEEK_MS) {
    weeks.push(new Date(time).toISOString().slice(0, 10))
  }
  return weeks
}

const id = (runId: string, group: string, key: string) => JSON.stringify([runId, group, key])

export class TrendTotals {
  private readonly answered = new Map<string, number>()
  private readonly voice = new Map<string, number>()
  private readonly mentions = new Map<string, MentionCount>()
  private readonly since = new Map<string, number>()
  readonly groups: string[]

  constructor(runs: TrendRun[], subjects: TrendSubject[], answered: AnsweredCount[], mentions: MentionCount[]) {
    for (const row of answered) this.answered.set(id(row.runId, row.group, ''), row.answers)
    this.groups = [...new Set(answered.map((row) => row.group))]

    const startedAt = new Map(runs.map((run) => [run.id, run.createdAt.getTime()]))
    for (const subject of subjects) this.since.set(subject.key, subject.since?.getTime() ?? -Infinity)
    for (const row of mentions) {
      const key = id(row.runId, row.group, row.key)
      const known = this.mentions.get(key)
      // A renamed competitor has one row per name it had
      this.mentions.set(
        key,
        known
          ? {
              ...known,
              mentions: known.mentions + row.mentions,
              ranked: known.ranked + row.ranked,
              rankSum: known.rankSum + row.rankSum,
              scored: known.scored + row.scored,
              scoreSum: known.scoreSum + row.scoreSum,
            }
          : row
      )
      const voice = id(row.runId, row.group, '')
      this.voice.set(voice, (this.voice.get(voice) ?? 0) + row.mentions)
      // Named in a run, so that run did look for it: a run can start before a competitor is added and answer after
      const at = startedAt.get(row.runId)
      if (at !== undefined && at < (this.since.get(row.key) ?? -Infinity)) this.since.set(row.key, at)
    }
  }

  /** The subject's figures over these runs, or null when none of them has an answer that looked for it. */
  metrics(runs: TrendRun[], key: string, group = ALL): TrendMetrics | null {
    const since = this.since.get(key) ?? -Infinity
    const total = { answers: 0, mentions: 0, voice: 0, ranked: 0, rankSum: 0, scored: 0, scoreSum: 0 }
    for (const run of runs) {
      if (run.createdAt.getTime() < since) continue
      total.answers += this.answered.get(id(run.id, group, '')) ?? 0
      total.voice += this.voice.get(id(run.id, group, '')) ?? 0
      const row = this.mentions.get(id(run.id, group, key))
      if (!row) continue
      total.mentions += row.mentions
      total.ranked += row.ranked
      total.rankSum += row.rankSum
      total.scored += row.scored
      total.scoreSum += row.scoreSum
    }
    if (!total.answers) return null
    const ratio = (sum: number, count: number) => (count ? sum / count : null)
    return {
      answers: total.answers,
      visibility: total.mentions / total.answers,
      position: ratio(total.rankSum, total.ranked),
      shareOfVoice: ratio(total.mentions, total.voice),
      sentiment: ratio(total.scoreSum, total.scored),
    }
  }

  /** One entry per week; null where nothing was measured. */
  weekly(runs: TrendRun[], weeks: string[], key: string, group = ALL): (TrendMetrics | null)[] {
    const byWeek = new Map<string, TrendRun[]>()
    for (const run of runs) {
      const week = weekOf(run.createdAt)
      byWeek.set(week, [...(byWeek.get(week) ?? []), run])
    }
    return weeks.map((week) => this.metrics(byWeek.get(week) ?? [], key, group))
  }
}

/** Current minus previous; null where either side was not measured. */
export function metricChange(current: TrendMetrics | null, previous: TrendMetrics | null) {
  const change = (metric: (typeof METRICS)[number]) => {
    const [now, before] = [current?.[metric] ?? null, previous?.[metric] ?? null]
    return now === null || before === null ? null : now - before
  }
  return {
    visibility: change('visibility'),
    position: change('position'),
    shareOfVoice: change('shareOfVoice'),
    sentiment: change('sentiment'),
  }
}
