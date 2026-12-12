import { describe, expect, it } from 'vitest'
import {
  doneWeekStart,
  focusGroups,
  focusSuggestions,
  focusSummary,
  orderReady,
  planDayPreselect,
  planDaySections,
} from '~/lib/task-focus'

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
    unlocks: [] as { status: string }[],
    ...extra,
  }
}

describe('focusGroups', () => {
  it('sorts open tasks into Now, Ready, Waiting, Blocked and Backlog; picks only in Today', () => {
    const progress = t({ status: 'in_progress', readiness: null })
    const review = t({ status: 'review', readiness: null })
    const ready = t()
    const waiting = t({ status: 'waiting', readiness: null })
    const blocked = t({ readiness: 'blocked' })
    const backlog = t({ status: 'backlog', readiness: null })
    const blockedBacklog = t({ status: 'backlog', readiness: 'blocked' })
    const picked = t()
    const doneToday = t({ status: 'done', readiness: null })
    const groups = focusGroups([progress, review, ready, waiting, blocked, backlog, blockedBacklog, picked], {
      picks: [picked, doneToday],
      doneThisWeek: [doneToday, t({ status: 'done', readiness: null })],
    })
    const ids = Object.fromEntries(groups.map((g) => [g.id, g.tasks.map((x) => x.id)]))
    expect(groups.map((g) => g.id)).toEqual(['today', 'now', 'ready', 'waiting', 'blocked', 'backlog', 'done'])
    expect(ids.today).toEqual([picked.id, doneToday.id])
    expect(groups[0]!.hint).toContain('1 of 2 done')
    expect(ids.now).toEqual([progress.id, review.id])
    expect(ids.ready).toEqual([ready.id])
    expect(ids.blocked).toEqual([blocked.id, blockedBacklog.id])
    expect(ids.backlog).toEqual([backlog.id])
    expect(ids.done).toHaveLength(1)
  })

  it('always shows Now and leaves other empty groups out', () => {
    expect(focusGroups([]).map((g) => g.id)).toEqual(['now'])
    expect(focusGroups([])[0]!.empty).toBe('Nothing in progress.')
    expect(focusGroups([t()]).find((g) => g.id === 'now')!.empty).toBe('Nothing in progress. Pick one from Ready.')
  })

  it('Now says the started tasks are on Today instead of "nothing in progress"', () => {
    const started = [t({ status: 'in_progress', readiness: null }), t({ status: 'review', readiness: null })]
    const other = t({ status: 'in_progress', readiness: null })
    const allPicked = focusGroups(started, { picks: started }).find((g) => g.id === 'now')!
    expect(allPicked.tasks).toEqual([])
    expect(allPicked.empty).toBe('The 2 tasks in progress are on Today.')
    expect(allPicked.hint).toBe('In progress · 2 more on Today')
    const some = focusGroups([...started, other], { picks: [started[0]!] }).find((g) => g.id === 'now')!
    expect(some.tasks.map((x) => x.id)).toEqual([started[1]!.id, other.id])
    expect(some.hint).toBe('In progress · 1 more on Today')
    // The summary still counts every started task.
    expect(focusSummary([...started, other], TODAY).inProgress).toBe(3)
  })
})

describe('focusSuggestions', () => {
  it('leaves out tasks a group already shows', () => {
    const waiting = t({ status: 'waiting', readiness: null })
    const ready = t()
    const grab = t()
    const groups = focusGroups([waiting, ready])
    const out = focusSuggestions([{ task: waiting }, { task: ready }, { task: grab }], groups)
    expect(out.map((s) => s.task.id)).toEqual([grab.id])
  })
})

describe('orderReady', () => {
  it('sorts by due date (none last), then by open tasks unlocked', () => {
    const late = t({ dueDate: '2026-12-20' })
    const soon = t({ dueDate: '2026-12-16' })
    const none = t()
    const unlocking = t({ unlocks: [{ status: 'todo' }, { status: 'done' }, { status: 'backlog' }] })
    expect(orderReady([none, late, unlocking, soon]).map((x) => x.id)).toEqual([
      soon.id,
      late.id,
      unlocking.id,
      none.id,
    ])
  })
})

describe('focusSummary', () => {
  it('counts each state and what is due within the week, overdue included', () => {
    const summary = focusSummary(
      [
        t({ status: 'in_progress', readiness: null, dueDate: '2026-12-10' }),
        t({ dueDate: '2026-12-21' }),
        t({ dueDate: '2026-12-22' }),
        t({ status: 'waiting', readiness: null }),
        t({ readiness: 'blocked' }),
        t({ status: 'done', readiness: null, dueDate: TODAY }),
      ],
      TODAY
    )
    expect(summary).toEqual({ inProgress: 1, ready: 2, waiting: 1, blocked: 1, dueThisWeek: 2 })
    expect(doneWeekStart(TODAY)).toBe('2026-12-09')
  })
})

describe('Plan my day', () => {
  it('lists each candidate once: In progress, Due this week, Suggested, Ready', () => {
    const started = t({ status: 'in_progress', readiness: null, dueDate: TODAY })
    const due = t({ dueDate: '2026-12-14' })
    const suggested = t({ status: 'backlog', readiness: null })
    const ready = t({ unlocks: [{ status: 'todo' }] })
    const sections = planDaySections([started, due, suggested, ready], [{ task: suggested, reason: 'Why' }], TODAY)
    expect(sections.map((s) => [s.id, s.items.map((i) => [i.task.id, i.why])])).toEqual([
      ['progress', [[started.id, 'Started']]],
      ['due', [[due.id, 'Overdue 2026-12-14']]],
      ['suggested', [[suggested.id, 'Why']]],
      ['ready', [[ready.id, 'Unlocks 1']]],
    ])
    expect(planDayPreselect(sections, [])).toEqual([started.id, due.id, suggested.id])
    expect(planDayPreselect(sections, [ready, t({ status: 'done', readiness: null })])).toEqual([ready.id])
    // A pick in any state is listed first, so it can be unticked.
    const waiting = t({ status: 'waiting', readiness: null })
    const withPicks = planDaySections([started, waiting], [], TODAY, undefined, [waiting])
    expect(withPicks[0]).toMatchObject({ id: 'today', items: [{ task: waiting, why: 'Picked' }] })
  })
})
