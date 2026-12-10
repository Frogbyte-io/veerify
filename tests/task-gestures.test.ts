import { describe, expect, it } from 'vitest'
import { longPressMoved, pullCommits, pullDistance, swipeAxis, swipeOffset, swipeOutcome } from '../lib/task-gestures'
import { crossBoardColumns, crossDropIsStale, crossMoveAnchors } from '../lib/tasks-view'

describe('task gestures', () => {
  it('locks the axis only after 10 px, and only clearly horizontal movement is a swipe', () => {
    expect(swipeAxis(6, 6)).toBeNull()
    expect(swipeAxis(20, 5)).toBe('x')
    expect(swipeAxis(-20, 10)).toBe('x')
    // Diagonal or vertical: scrolling wins for the rest of the touch.
    expect(swipeAxis(15, 12)).toBe('y')
    expect(swipeAxis(2, 30)).toBe('y')
  })

  it('a swipe past min(120 px, 35 %) commits: right is Done, left is Assign; shorter swipes spring back', () => {
    expect(swipeOutcome(119, 390)).toBe('cancel')
    expect(swipeOutcome(120, 390)).toBe('done')
    // A narrow row commits at 35 % of its width.
    expect(swipeOutcome(106, 300)).toBe('done')
    expect(swipeOutcome(-119, 390)).toBe('cancel')
    expect(swipeOutcome(-120, 390)).toBe('assign')
    expect(swipeOutcome(-300, 390)).toBe('assign')
    expect(swipeOutcome(-106, 300)).toBe('assign')
    expect(swipeOutcome(10, 390)).toBe('cancel')
    // A row not measured yet (width 0) never commits.
    expect(swipeOutcome(5, 0)).toBe('cancel')
    expect(swipeOutcome(200, 0)).toBe('cancel')
    expect(swipeOutcome(-100, 0)).toBe('cancel')
  })

  it('the row follows the finger within its width', () => {
    expect(swipeOffset(500, 390)).toBe(390)
    expect(swipeOffset(-500, 390)).toBe(-390)
    expect(swipeOffset(-50, 390, false)).toBe(0)
  })

  it('a long press survives up to 8 px of movement', () => {
    expect(longPressMoved(5, 5)).toBe(false)
    expect(longPressMoved(6, 6)).toBe(true)
  })

  it('pull to refresh follows at half the distance, capped, and commits at 64 px', () => {
    expect(pullDistance(-20)).toBe(0)
    expect(pullDistance(100)).toBe(50)
    expect(pullDistance(1000)).toBe(96)
    expect(pullCommits(pullDistance(127))).toBe(false)
    expect(pullCommits(pullDistance(128))).toBe(true)
  })
})

describe('cross-project board', () => {
  const t = (id: string, projectId: string | null, status: 'todo' | 'done', position: number, number = 1) => ({
    id,
    projectId,
    status,
    position,
    number,
  })

  it('keeps each project together: personal first, then the projects in order, by position', () => {
    const columns = crossBoardColumns(
      [
        t('b1', 'b', 'todo', 1),
        t('a2', 'a', 'todo', 2048),
        t('p', null, 'todo', 5),
        t('a1', 'a', 'todo', 1024),
        t('x', 'gone', 'todo', 0),
        t('d', 'a', 'done', 1),
      ],
      [{ id: 'a' }, { id: 'b' }]
    )
    expect(columns.todo.map((task) => task.id)).toEqual(['p', 'a1', 'a2', 'b1', 'x'])
    expect(columns.done.map((task) => task.id)).toEqual(['d'])
    expect(columns.backlog).toEqual([])
  })

  it('drop anchors skip cards of other spaces', () => {
    const column = [
      { id: 'a1', projectId: 'a' },
      { id: 'b1', projectId: 'b' },
      { id: 'moved', projectId: 'a' },
      { id: 'b2', projectId: 'b' },
      { id: 'a2', projectId: 'a' },
    ]
    expect(crossMoveAnchors(column, 2)).toEqual({ beforeId: 'a1', afterId: null })
    expect(crossMoveAnchors(column.slice(1), 1)).toEqual({ beforeId: null, afterId: 'a2' })
    expect(
      crossMoveAnchors(
        [
          { id: 'only', projectId: null },
          { id: 'x', projectId: 'a' },
        ],
        0
      )
    ).toEqual({
      beforeId: null,
      afterId: null,
    })
  })
})

describe('crossDropIsStale', () => {
  const dragged = { id: 'm', status: 'todo', projectId: 'a' }
  const board = (tasks: { id: string; status: string; projectId: string | null }[]) => (id: string) =>
    tasks.find((item) => item.id === id)
  const anchors = { beforeId: 'n', afterId: null }

  it('keeps a drop on a board that did not change', () => {
    const live = board([dragged, { id: 'n', status: 'done', projectId: 'a' }])
    expect(crossDropIsStale({ dragged, fromStatus: 'todo', toStatus: 'done', anchors, live })).toBe(false)
  })

  it('drops it when the card moved, left the list or was transferred meanwhile', () => {
    const neighbour = { id: 'n', status: 'done', projectId: 'a' }
    expect(
      crossDropIsStale({
        dragged,
        fromStatus: 'todo',
        toStatus: 'done',
        anchors,
        live: board([{ ...dragged, status: 'done' }, neighbour]),
      })
    ).toBe(true)
    expect(crossDropIsStale({ dragged, fromStatus: 'todo', toStatus: 'done', anchors, live: board([neighbour]) })).toBe(
      true
    )
    // Transferred to another space: same status, different project.
    expect(
      crossDropIsStale({
        dragged,
        fromStatus: 'todo',
        toStatus: 'done',
        anchors: { beforeId: null, afterId: null },
        live: board([{ ...dragged, projectId: 'b' }]),
      })
    ).toBe(true)
  })

  it('drops it when a neighbour it is placed against left the column or the space', () => {
    expect(
      crossDropIsStale({
        dragged,
        fromStatus: 'todo',
        toStatus: 'done',
        anchors,
        live: board([dragged, { id: 'n', status: 'review', projectId: 'a' }]),
      })
    ).toBe(true)
    expect(
      crossDropIsStale({
        dragged,
        fromStatus: 'todo',
        toStatus: 'done',
        anchors,
        live: board([dragged, { id: 'n', status: 'done', projectId: null }]),
      })
    ).toBe(true)
    expect(crossDropIsStale({ dragged, fromStatus: 'todo', toStatus: 'done', anchors, live: board([dragged]) })).toBe(
      true
    )
  })
})
