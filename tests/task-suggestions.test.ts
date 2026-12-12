import { describe, expect, it } from 'vitest'
import {
  describeSuggestion,
  isDueNotStarted,
  isSuggestable,
  pickSuggestions,
  type SuggestionCandidate,
} from '~/lib/task-suggestions'

const TODAY = '2026-12-15'
let n = 0
function t(extra: Record<string, unknown> = {}) {
  n += 1
  return {
    id: `t${n}`,
    key: `ACME-${n}`,
    status: 'todo',
    dueDate: null as string | null,
    readiness: 'ready' as string | null,
    waiting: null as { reason: string | null; until: string | null } | null,
    ...extra,
  }
}

describe('suggestion rules', () => {
  it('only startable tasks are suggestable', () => {
    expect(isSuggestable(t())).toBe(true)
    expect(isSuggestable(t({ status: 'in_progress', readiness: null }))).toBe(true)
    expect(isSuggestable(t({ status: 'waiting', waiting: { reason: null, until: '2026-12-16' } }))).toBe(false)
    expect(isSuggestable(t({ readiness: 'blocked' }))).toBe(false)
    expect(isSuggestable(t({ status: 'done', readiness: null }))).toBe(false)
  })

  it('due within 5 days and not started', () => {
    expect(isDueNotStarted(t({ dueDate: '2026-12-20' }), TODAY)).toBe(true)
    expect(isDueNotStarted(t({ dueDate: '2026-12-01', status: 'backlog', readiness: null }), TODAY)).toBe(true)
    expect(isDueNotStarted(t({ dueDate: '2026-12-21' }), TODAY)).toBe(false)
    expect(isDueNotStarted(t({ dueDate: TODAY, status: 'in_progress', readiness: null }), TODAY)).toBe(false)
    expect(isDueNotStarted(t({ dueDate: TODAY, readiness: 'blocked' }), TODAY)).toBe(false)
  })

  it('says why, with a key that changes with the reason', () => {
    const task = t()
    const waited = describeSuggestion(
      { kind: 'waited_on', task, people: ['Alex Smith'], unlocks: [{ id: 'u2', key: 'ACME-9' }] },
      TODAY
    )
    expect(waited).toMatchObject({ reason: 'Alex is waiting on this · unlocks ACME-9', action: 'today' })
    const more = describeSuggestion(
      {
        kind: 'waited_on',
        task,
        people: ['Alex', 'Sam'],
        unlocks: [
          { id: 'u2', key: 'ACME-9' },
          { id: 'u3', key: 'ACME-10' },
        ],
      },
      TODAY
    )
    expect(more.reason).toBe('Alex and 1 more are waiting on this · unlocks ACME-9, ACME-10')
    expect(more.reasonKey).not.toBe(waited.reasonKey)
    expect(describeSuggestion({ kind: 'due', task: t({ dueDate: '2026-12-10' }) }, TODAY).reason).toBe(
      'Overdue since Dec 10 and not started'
    )
    expect(describeSuggestion({ kind: 'grab', task, projectName: 'Acme', unlocks: 2 }, TODAY)).toMatchObject({
      reason: 'Nobody on it · ready · Acme · unlocks 2',
      action: 'take',
    })
  })
})

describe('pickSuggestions', () => {
  it('orders by kind, shows each task once, at most 3 unowned and 6 in all', () => {
    const due = t({ dueDate: TODAY })
    const waited = t()
    const grabs = [t(), t(), t(), t()]
    const candidates: SuggestionCandidate[] = [
      ...grabs.map((task) => ({ kind: 'grab' as const, task, projectName: 'Acme', unlocks: 0 })),
      { kind: 'due', task: due },
      { kind: 'waited_on', task: waited, people: ['Alex'], unlocks: [{ id: 'x', key: 'ACME-99' }] },
      { kind: 'due', task: waited },
    ]
    const out = pickSuggestions(candidates, { today: TODAY, picked: new Set(), dismissed: new Map() })
    expect(out.map((s) => [s.task.id, s.kind])).toEqual([
      [waited.id, 'waited_on'],
      [due.id, 'due'],
      [grabs[0]!.id, 'grab'],
      [grabs[1]!.id, 'grab'],
      [grabs[2]!.id, 'grab'],
    ])
    const many = Array.from({ length: 9 }, () => ({ kind: 'due' as const, task: t({ dueDate: TODAY }) }))
    expect(pickSuggestions(many, { today: TODAY, picked: new Set(), dismissed: new Map() })).toHaveLength(6)
  })

  it('leaves out Waiting, blocked and done tasks from every source', () => {
    const waiting = t({ status: 'waiting', waiting: { reason: 'Parts', until: TODAY } })
    const blocked = t({ readiness: 'blocked', dueDate: TODAY })
    const done = t({ status: 'done', readiness: null })
    const candidates: SuggestionCandidate[] = [
      { kind: 'waited_on', task: waiting, people: ['Alex'], unlocks: [{ id: 'x', key: 'ACME-99' }] },
      { kind: 'due', task: blocked },
      { kind: 'grab', task: done, projectName: 'Acme', unlocks: 0 },
    ]
    expect(pickSuggestions(candidates, { today: TODAY, picked: new Set(), dismissed: new Map() })).toEqual([])
  })

  it('leaves out picks and Not now until the reason changes', () => {
    const task = t({ dueDate: TODAY })
    const candidates: SuggestionCandidate[] = [{ kind: 'due', task }]
    const none = { today: TODAY, picked: new Set<string>(), dismissed: new Map<string, string>() }
    expect(pickSuggestions(candidates, { ...none, picked: new Set([task.id]) })).toEqual([])
    expect(pickSuggestions(candidates, { ...none, dismissed: new Map([[task.id, `due:${TODAY}`]]) })).toEqual([])
    expect(pickSuggestions(candidates, { ...none, dismissed: new Map([[task.id, 'due:2026-12-01']]) })).toHaveLength(1)
  })
})
