import { describe, expect, it } from 'vitest'

import { combinedMoveLosses, describeMoveLosses, mapLimited, splitMove, type MovePlanSummary } from '~/lib/task-move'

const plan = (patch: Partial<MovePlanSummary> = {}): MovePlanSummary => ({
  to: { name: 'Ops' },
  epic: null,
  droppedAssignees: [],
  droppedFollowers: [],
  droppedLabels: [],
  droppedFeedback: [],
  inboxUnlinked: false,
  ...patch,
})

describe('describeMoveLosses', () => {
  it('says nothing when everything comes along', () => {
    expect(describeMoveLosses(plan())).toEqual([])
  })

  it('splits dropped assignees by whether they also follow, and names nobody twice', () => {
    const ann = { id: 'a', name: 'Ann' }
    const bo = { id: 'b', name: 'Bo' }
    const cy = { id: 'c', name: 'Cy' }
    expect(describeMoveLosses(plan({ droppedAssignees: [ann, bo], droppedFollowers: [bo, cy] }))).toEqual([
      'Ann cannot open Ops and will be unassigned.',
      'Bo cannot open Ops and will be unassigned and stop following it.',
      'Cy cannot open Ops and will stop following it.',
    ])
  })

  it('lists every other loss', () => {
    expect(
      describeMoveLosses(
        plan({
          epic: { title: 'Q1' },
          droppedLabels: ['ui', 'Zeta'],
          droppedFeedback: [{ title: 'Post' }],
          inboxUnlinked: true,
          droppedMentions: 2,
          droppedReminders: 1,
        })
      )
    ).toEqual([
      'The epic "Q1" is removed: epics belong to one project.',
      'Ops has no labels "ui" and "Zeta": dropped.',
      'Feedback links to "Post" are removed: feedback belongs to one project.',
      'The link to its Inbox conversation is removed.',
      '2 people mentioned in it cannot open Ops: the mentions stay as text.',
      '1 reminder of people who cannot open Ops will be removed.',
    ])
  })
})

describe('moving several tasks', () => {
  const a = { id: 'a', key: 'VEER-1', projectId: 'p1' }
  const b = { id: 'b', key: 'VEER-2', projectId: 'p2' }
  const c = { id: 'c', key: 'ME-1', projectId: null }
  const plan = (extra: Partial<MovePlanSummary> = {}): MovePlanSummary => ({
    to: { name: 'Ops' },
    epic: null,
    droppedAssignees: [],
    droppedFollowers: [],
    droppedLabels: [],
    droppedFeedback: [],
    inboxUnlinked: false,
    ...extra,
  })

  it('skips tasks already there and previews only moves between projects', () => {
    expect(splitMove([a, b, c], 'p2')).toEqual({ move: [a, c], skip: [b], preview: [a] })
    expect(splitMove([a, b, c], 'personal')).toEqual({ move: [a, b], skip: [c], preview: [] })
  })

  it('combines the previews by task, leaving out tasks that lose nothing', () => {
    expect(
      combinedMoveLosses([
        { key: 'VEER-1', plan: plan({ droppedLabels: ['bug'] }) },
        { key: 'VEER-2', plan: plan() },
        { key: 'VEER-3', plan: null },
      ])
    ).toEqual([{ key: 'VEER-1', lines: ['Ops has no label "bug": dropped.'] }])
  })

  it('mapLimited keeps the order and never runs more than the limit at once', async () => {
    let running = 0
    let most = 0
    const out = await mapLimited([1, 2, 3, 4, 5], 2, async (n) => {
      running++
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 5 - n))
      running--
      return n * 10
    })
    expect(out).toEqual([10, 20, 30, 40, 50])
    expect(most).toBe(2)
  })
})
