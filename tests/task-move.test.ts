import { describe, expect, it } from 'vitest'

import { describeMoveLosses, type MovePlanSummary } from '~/lib/task-move'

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
