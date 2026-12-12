import { describe, expect, it } from 'vitest'
import {
  applyPendingMoves,
  settleMove,
  groupTasksByLabel,
  groupBoardColumns,
  isQuickCreateKey,
  finishFieldSave,
  mergeTaskDrafts,
  planFieldSave,
  reconcileDraftField,
  rereadTaskPages,
  moveAnchors,
  sortTasks,
  shortAge,
} from '~/lib/tasks-view'

describe('sortTasks by due date', () => {
  it('keeps tasks without a due date last both ways', () => {
    const base = { title: 'x', type: 'task', status: 'todo', priority: 'none', updatedAt: '' }
    const tasks = [
      { ...base, number: 1, dueDate: null },
      { ...base, number: 2, dueDate: '2026-12-09' },
      { ...base, number: 3, dueDate: '2026-12-01' },
    ]
    expect(sortTasks(tasks, 'dueDate', 'asc').map((task) => task.number)).toEqual([3, 2, 1])
    expect(sortTasks(tasks, 'dueDate', 'desc').map((task) => task.number)).toEqual([2, 3, 1])
  })
})

describe('groupBoardColumns', () => {
  it('returns every status, each sorted by position', () => {
    const columns = groupBoardColumns([
      { id: 'b', status: 'todo' as const, position: 2048 },
      { id: 'a', status: 'todo' as const, position: 1024 },
      { id: 'c', status: 'done' as const, position: 1 },
    ])
    expect(Object.keys(columns)).toEqual(['backlog', 'todo', 'in_progress', 'waiting', 'review', 'done'])
    expect(columns.todo.map((task) => task.id)).toEqual(['a', 'b'])
    expect(columns.backlog).toEqual([])
  })
})

describe('moveAnchors', () => {
  it('anchors below the card above', () => {
    expect(moveAnchors([{ id: 'a' }, { id: 'm' }, { id: 'b' }], 1)).toEqual({ beforeId: 'a', afterId: null })
  })

  it('anchors above the card below at the top of a column', () => {
    expect(moveAnchors([{ id: 'm' }, { id: 'b' }], 0)).toEqual({ beforeId: null, afterId: 'b' })
  })

  it('sends no anchor into an empty column', () => {
    expect(moveAnchors([{ id: 'm' }], 0)).toEqual({ beforeId: null, afterId: null })
  })
})

describe('sortTasks', () => {
  const tasks = [
    { number: 1, title: 'b', type: 'task', status: 'done', priority: 'urgent', updatedAt: '2026-01-02' },
    { number: 3, title: 'a', type: 'bug', status: 'backlog', priority: 'none', updatedAt: '2026-01-03' },
    { number: 2, title: 'c', type: 'story', status: 'todo', priority: 'low', updatedAt: '2026-01-01' },
  ] as const

  it('orders priorities from none to urgent', () => {
    expect(sortTasks([...tasks], 'priority', 'asc').map((task) => task.priority)).toEqual(['none', 'low', 'urgent'])
  })

  it('orders keys by number, descending', () => {
    expect(sortTasks([...tasks], 'key', 'desc').map((task) => task.number)).toEqual([3, 2, 1])
  })

  it('orders statuses by the board order and does not mutate its input', () => {
    const input = [...tasks]
    expect(sortTasks(input, 'status', 'asc').map((task) => task.status)).toEqual(['backlog', 'todo', 'done'])
    expect(input.map((task) => task.number)).toEqual([1, 3, 2])
  })
})

describe('isQuickCreateKey', () => {
  const body = { tagName: 'BODY', isContentEditable: false, closest: () => null } as unknown as EventTarget

  it('opens on n, and on N with Caps Lock', () => {
    expect(isQuickCreateKey({ key: 'n', target: body })).toBe(true)
    expect(isQuickCreateKey({ key: 'N', target: body })).toBe(true)
  })

  it('ignores modifiers, other keys and handled events', () => {
    expect(isQuickCreateKey({ key: 'n', ctrlKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'n', metaKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'n', altKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'N', shiftKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'n', defaultPrevented: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'm', target: body })).toBe(false)
  })

  it('never fires while typing', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(isQuickCreateKey({ key: 'n', target: { tagName } as unknown as EventTarget })).toBe(false)
    }
    const editable = { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget
    expect(isQuickCreateKey({ key: 'n', target: editable })).toBe(false)
  })
})

describe('mergeTaskDrafts', () => {
  const previous = { title: 'Old title', description: 'Old body' }

  it('takes the saved values for fields the user has not changed', () => {
    const next = { title: 'New title', description: 'New body' }
    expect(mergeTaskDrafts({ ...previous }, previous, next)).toEqual(next)
  })

  it('keeps what the user typed while a save or refetch was in flight', () => {
    const draft = { title: 'Old title', description: 'Typed meanwhile' }
    expect(mergeTaskDrafts(draft, previous, { title: 'Saved title', description: 'Old body' })).toEqual({
      title: 'Saved title',
      description: 'Typed meanwhile',
    })
  })
})

describe('field saves', () => {
  const idle = { sending: null, queued: null }

  it('sends a changed draft and skips an unchanged one', () => {
    expect(planFieldSave(idle, 'B', 'A')).toEqual({ state: { sending: 'B', queued: null }, send: 'B' })
    expect(planFieldSave(idle, 'A', 'A')).toEqual({ state: idle, send: null })
  })

  it('queues a change back to the stored value while another value is in flight (A to B to A)', () => {
    const inFlight = { sending: 'B', queued: null }
    const planned = planFieldSave(inFlight, 'A', 'A')
    expect(planned).toEqual({ state: { sending: 'B', queued: 'A' }, send: null })
    expect(finishFieldSave(planned.state)).toEqual({ state: { sending: 'A', queued: null }, send: 'A' })
  })

  it('compares with the newest intended value, not the stored one', () => {
    expect(planFieldSave({ sending: 'B', queued: null }, 'B', 'A')).toEqual({
      state: { sending: 'B', queued: null },
      send: null,
    })
    expect(planFieldSave({ sending: 'B', queued: 'C' }, 'C', 'A').send).toBeNull()
  })

  it('goes idle when nothing is queued', () => {
    expect(finishFieldSave({ sending: 'B', queued: null })).toEqual({ state: idle, send: null })
  })

  it('only overwrites a draft that still holds the value the request sent', () => {
    expect(reconcileDraftField('B', 'B', 'B saved')).toBe('B saved')
    expect(reconcileDraftField('typed after', 'B', 'B saved')).toBe('typed after')
  })
})

describe('grouping tasks across projects', () => {
  const projects = [
    { id: 'p1', name: 'Veerify', organizationName: 'Acme' },
    { id: 'p2', name: 'App', organizationName: 'Beta' },
  ]
  const tasks = [
    { id: 't1', projectId: 'p2', status: 'todo' },
    { id: 't2', projectId: null, status: 'done' },
    { id: 't3', projectId: 'p1', status: 'todo' },
    { id: 't4', projectId: 'p2', status: 'backlog' },
  ]

  it('groups by project in project order, personal tasks first, empty projects left out', async () => {
    const { groupTasksByProject } = await import('~/lib/tasks-view')
    const groups = groupTasksByProject(tasks, projects)
    expect(groups.map((g) => [g.id, g.label, g.tasks.map((t) => t.id)])).toEqual([
      ['personal', 'Personal', ['t2']],
      ['p1', 'Veerify · Acme', ['t3']],
      ['p2', 'App · Beta', ['t1', 't4']],
    ])
    const oneWorkspace = groupTasksByProject(tasks.slice(0, 1), [{ id: 'p2', name: 'App', organizationName: 'Beta' }])
    expect(oneWorkspace[0]!.label).toBe('App')
  })

  it('labels a project with its workspace only when the projects span workspaces', async () => {
    const { projectLabelAmong } = await import('~/lib/tasks-view')
    expect(projectLabelAmong(projects[0]!, projects)).toBe('Veerify · Acme')
    expect(projectLabelAmong(projects[0]!, projects.slice(0, 1))).toBe('Veerify')
    // Two workspaces with one name are still two workspaces.
    const sameName = [
      { name: 'Web', organizationId: 'o1', organizationName: 'Acme' },
      { name: 'Web', organizationId: 'o2', organizationName: 'Acme' },
    ]
    expect(projectLabelAmong(sameName[0]!, sameName)).toBe('Web · Acme')
  })

  it('groups by status in board order', async () => {
    const { groupTasksByStatus } = await import('~/lib/tasks-view')
    expect(groupTasksByStatus(tasks).map((g) => [g.id, g.label, g.tasks.map((t) => t.id)])).toEqual([
      ['backlog', 'Backlog', ['t4']],
      ['todo', 'Todo', ['t1', 't3']],
      ['done', 'Done', ['t2']],
    ])
  })

  it('appends a page without duplicates', async () => {
    const { appendTasks } = await import('~/lib/tasks-view')
    expect(appendTasks([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }]).map((t) => t.id)).toEqual([
      'a',
      'b',
      'c',
    ])
  })
})

describe('task links', () => {
  it('names the project of a project task and nothing for a personal one', async () => {
    const { taskHref } = await import('~/lib/tasks-view')
    expect(taskHref({ key: 'VEER-3', projectId: 'p1' }, '/tasks/mine')).toEqual({
      path: '/tasks/VEER-3',
      query: { project: 'p1', from: '/tasks/mine' },
    })
    expect(taskHref({ key: 'ME-2', projectId: null }, '/tasks/mine')).toEqual({
      path: '/tasks/ME-2',
      query: { from: '/tasks/mine' },
    })
  })

  it('knows which paths are task views to go back to', async () => {
    const { isTasksViewPath } = await import('~/lib/tasks-view')
    for (const path of ['/tasks', '/tasks?view=list', '/tasks/personal', '/tasks/mine?assignee=none']) {
      expect(isTasksViewPath(path), path).toBe(true)
    }
    for (const path of ['/tasks/VEER-1', '//evil.com', '/tasks/settings', 'https://x.test/tasks']) {
      expect(isTasksViewPath(path), path).toBe(false)
    }
  })
})

describe('resolvedTaskLocation', () => {
  it('stays put when the URL already names the current key and project', async () => {
    const { resolvedTaskLocation } = await import('~/lib/tasks-view')
    const found = { key: 'VEER-1', projectId: 'pB' }
    expect(resolvedTaskLocation({ key: 'VEER-1', query: { project: 'pB' } }, found)).toBeNull()
    // An unqualified key the server found in the active workspace needs no project.
    expect(resolvedTaskLocation({ key: 'VEER-1', query: {} }, found)).toBeNull()
    expect(resolvedTaskLocation({ key: 'ME-2', query: {} }, { key: 'ME-2', projectId: 'personal' })).toBeNull()
  })

  it('replaces the project when only the project changed (same key in another workspace)', async () => {
    const { resolvedTaskLocation } = await import('~/lib/tasks-view')
    expect(
      resolvedTaskLocation(
        { key: 'VEER-1', query: { project: 'pA', from: '/tasks/mine' } },
        { key: 'VEER-1', projectId: 'pB' }
      )
    ).toEqual({ path: '/tasks/VEER-1', query: { project: 'pB', from: '/tasks/mine' } })
  })

  it('goes to the new key, naming its project, or none for a personal task', async () => {
    const { resolvedTaskLocation } = await import('~/lib/tasks-view')
    expect(resolvedTaskLocation({ key: 'ME-3', query: {} }, { key: 'VEER-9', projectId: 'pA' })).toEqual({
      path: '/tasks/VEER-9',
      query: { project: 'pA' },
    })
    expect(
      resolvedTaskLocation(
        { key: 'VEER-9', query: { project: 'pA', from: '/tasks' } },
        { key: 'ME-4', projectId: 'personal' }
      )
    ).toEqual({ path: '/tasks/ME-4', query: { from: '/tasks' } })
  })
})

describe('rereadTaskPages', () => {
  const rows = Array.from({ length: 1200 }, (_, index) => ({ id: `t${index}` }))
  const api = (calls: Array<[number, number]>) => async (offset: number, limit: number) => {
    calls.push([offset, limit])
    return { tasks: rows.slice(offset, offset + limit), projects: ['p'], hasMore: offset + limit < rows.length }
  }

  it('keeps a list extended past one page at its shown length', async () => {
    const calls: Array<[number, number]> = []
    const result = await rereadTaskPages(api(calls), 700, 100)
    expect(calls).toEqual([
      [0, 500],
      [500, 200],
    ])
    expect(result.tasks.map((task) => task.id)).toEqual(rows.slice(0, 700).map((task) => task.id))
    expect(result).toMatchObject({ projects: ['p'], hasMore: true })
  })

  it('reads at least the minimum and stops when the list ends', async () => {
    const calls: Array<[number, number]> = []
    expect((await rereadTaskPages(api(calls), 3, 100)).tasks).toHaveLength(100)
    const short = await rereadTaskPages(async () => ({ tasks: rows.slice(0, 40), hasMore: false }), 600, 100)
    expect(short).toMatchObject({ projects: [], hasMore: false })
    expect(short.tasks).toHaveLength(40)
  })

  it("keeps the People board's roster from the first page of the workspace read", async () => {
    let org = 'w1'
    const fetchPage = async (offset: number, limit: number) => {
      const page = {
        tasks: rows.slice(offset, offset + limit),
        hasMore: true,
        organizationId: org,
        people: offset === 0 ? [{ id: `${org}-person` }] : undefined,
      }
      org = 'w2'
      return page
    }
    const result = await rereadTaskPages(fetchPage, 700, 100)
    expect(result.people).toEqual([{ id: 'w2-person' }])
    expect((await rereadTaskPages(api([]), 100, 100)).people).toBeUndefined()
  })

  it("keeps the list's workspace and starts again when a later page is another workspace's", async () => {
    let org = 'w1'
    const calls: number[] = []
    const fetchPage = async (offset: number, limit: number) => {
      calls.push(offset)
      const page = { tasks: rows.slice(offset, offset + limit), hasMore: true, organizationId: org }
      // The workspace switches after the first page.
      org = 'w2'
      return page
    }
    const result = await rereadTaskPages(fetchPage, 700, 100)
    expect(calls).toEqual([0, 500, 0, 500])
    expect(result.organizationId).toBe('w2')
    expect(result.tasks).toHaveLength(700)
  })
})

describe('applyPendingMoves', () => {
  const card = (id: string, status: 'todo' | 'review', position: number) => ({ id, status, position })
  const columns = () =>
    groupBoardColumns([card('a', 'todo', 1), card('b', 'todo', 2), card('x', 'review', 1), card('y', 'review', 2)])

  it('puts a card in flight where it was dropped, not by its old position', () => {
    const next = applyPendingMoves(columns(), { a: { status: 'review', beforeId: 'x', afterId: null } })
    expect(next.todo.map((item) => item.id)).toEqual(['b'])
    expect(next.review.map((item) => item.id)).toEqual(['x', 'a', 'y'])
    expect(next.review[1]!.status).toBe('review')
    expect(
      applyPendingMoves(columns(), { a: { status: 'review', beforeId: null, afterId: 'x' } }).review.map((i) => i.id)
    ).toEqual(['a', 'x', 'y'])
    expect(
      applyPendingMoves(columns(), { a: { status: 'review', beforeId: null, afterId: null } }).review.map((i) => i.id)
    ).toEqual(['x', 'y', 'a'])
  })

  it('replays moves in drop order over the saved columns, so a neighbour that moves later is still found', () => {
    // Todo: A, C, D, B. B is dropped right after A, then A is dragged to Review; both still in flight.
    const base = groupBoardColumns([
      { id: 'a', status: 'todo' as const, position: 1 },
      { id: 'c', status: 'todo' as const, position: 2 },
      { id: 'd', status: 'todo' as const, position: 3 },
      { id: 'b', status: 'todo' as const, position: 4 },
    ])
    const next = applyPendingMoves(base, {
      b: { status: 'todo', beforeId: 'a', afterId: null },
      a: { status: 'review', beforeId: null, afterId: null },
    })
    expect(next.todo.map((item) => item.id)).toEqual(['b', 'c', 'd'])
    expect(next.review.map((item) => item.id)).toEqual(['a'])
  })

  it('leaves the columns alone without moves, and ignores a card no longer listed', () => {
    const base = columns()
    expect(applyPendingMoves(base, {})).toBe(base)
    expect(applyPendingMoves(base, { gone: { status: 'todo', beforeId: null, afterId: null } }).todo).toHaveLength(2)
  })
})

describe('shortAge', () => {
  const now = new Date('2026-12-08T12:00:00Z')
  it('shortens an age like a mobile issue list', () => {
    const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
    expect(shortAge(ago(20_000), now)).toBe('now')
    expect(shortAge(ago(5 * 60_000), now)).toBe('5m')
    expect(shortAge(ago(3 * 3600_000), now)).toBe('3h')
    expect(shortAge(ago(3 * 86400_000), now)).toBe('3d')
    expect(shortAge(ago(65 * 86400_000), now)).toBe('2mo')
    expect(shortAge(ago(400 * 86400_000), now)).toBe('1y')
    // 360-364 days: a year, never "0y".
    expect(shortAge(ago(362 * 86400_000), now)).toBe('1y')
    expect(shortAge(ago(359 * 86400_000), now)).toBe('11mo')
    expect(shortAge(null, now)).toBe('')
    expect(shortAge(ago(-60_000), now)).toBe('now')
  })
})

describe('groupTasksByLabel', () => {
  const bug = { id: 'l1', name: 'bug', color: '#ef4444' }
  const api = { id: 'l2', name: 'API', color: '#3b82f6' }
  it('lists a task under each of its labels, groups by name, No label last', () => {
    const tasks = [
      { id: 't1', labels: [bug, api] },
      { id: 't2', labels: [] },
      { id: 't3', labels: [bug] },
    ]
    expect(groupTasksByLabel(tasks).map((g) => [g.label, g.tasks.map((t) => t.id)])).toEqual([
      ['API', ['t1']],
      ['bug', ['t1', 't3']],
      ['No label', ['t2']],
    ])
  })
  it('has no No label group when every task has a label, and nothing for no tasks', () => {
    expect(groupTasksByLabel([{ id: 't1', labels: [bug] }]).map((g) => g.id)).toEqual(['l1'])
    expect(groupTasksByLabel([])).toEqual([])
  })
})

describe('settleMove', () => {
  const move = (
    beforeId: string | null
  ): { status: 'todo'; beforeId: string | null; afterId: null; settled?: boolean } => ({
    status: 'todo',
    beforeId,
    afterId: null,
  })

  it('keeps an answered move in the replay while an earlier one is still in flight', () => {
    // A was dropped below X, then B between X and A; B answers first.
    const moves = { a: move('x'), b: move('x') }
    const afterB = settleMove(moves, 'b', 'answered')
    expect(Object.keys(afterB)).toEqual(['a', 'b'])
    expect(afterB.b!.settled).toBe(true)
    // Replayed in drop order the board still shows X, B, A.
    const base = groupBoardColumns([
      { id: 'x', status: 'todo' as const, position: 1 },
      { id: 'a', status: 'todo' as const, position: 9 },
      { id: 'b', status: 'todo' as const, position: 8 },
    ])
    expect(applyPendingMoves(base, afterB).todo.map((item) => item.id)).toEqual(['x', 'b', 'a'])
    // Once A answers, both leave the replay.
    expect(settleMove(afterB, 'a', 'answered')).toEqual({})
  })

  it('a refused move leaves at once; settled ones behind it go once nothing unsettled comes first', () => {
    const moves = { a: move('x'), b: { ...move('x'), settled: true }, c: move(null) }
    expect(Object.keys(settleMove(moves, 'a', 'dropped'))).toEqual(['c'])
    expect(Object.keys(settleMove(moves, 'c', 'dropped'))).toEqual(['a', 'b'])
  })
})
