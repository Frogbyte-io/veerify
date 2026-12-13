import { describe, expect, it } from 'vitest'

import {
  epicActivityText,
  epicPanelQuery,
  epicProgress,
  epicTargetRisk,
  epicTaskGroups,
  isEpicKey,
  type EpicTask,
} from '../lib/task-epic'

const t = (key: string, status: string, extra: Partial<EpicTask> = {}): EpicTask => ({ key, status, ...extra })

const tasks: EpicTask[] = [
  t('A-1', 'done'),
  t('A-2', 'in_progress'),
  t('A-3', 'review'),
  t('A-4', 'waiting'),
  t('A-5', 'todo', { readiness: 'blocked', needs: [{ key: 'A-2', status: 'in_progress' }] }),
  t('A-6', 'backlog', {
    readiness: 'blocked',
    needs: [
      { key: 'A-1', status: 'done' },
      { key: 'A-3', status: 'review' },
    ],
    needsHidden: 2,
  }),
  t('A-7', 'todo', { readiness: 'ready' }),
]

describe('epic keys and links', () => {
  it('tells epic keys from task keys', () => {
    expect(isEpicKey('VEER-E12')).toBe(true)
    expect(isEpicKey('veer-e3')).toBe(true)
    expect(isEpicKey('VEER-12')).toBe(false)
    expect(isEpicKey(undefined)).toBe(false)
  })

  it('opens an epic over the current list and drops or sets full', () => {
    const epic = { key: 'VEER-E2', projectId: 'p1' }
    expect(epicPanelQuery({ view: 'all', full: '1' }, epic)).toEqual({
      view: 'all',
      task: 'VEER-E2',
      taskProject: 'p1',
    })
    expect(epicPanelQuery({}, epic, { full: true })).toMatchObject({ full: '1' })
  })
})

describe('epicProgress and epicTaskGroups', () => {
  it('counts each task in one bucket', () => {
    expect(epicProgress(tasks)).toEqual({ total: 7, done: 1, inProgress: 2, waiting: 1, blocked: 2, todo: 1 })
  })

  it('groups In progress, Waiting / Blocked, To do and Done, leaving out empty groups', () => {
    const groups = epicTaskGroups(tasks)
    expect(groups.map((g) => [g.key, g.tasks.map((x) => x.key)])).toEqual([
      ['inProgress', ['A-2', 'A-3']],
      ['stuck', ['A-4', 'A-5', 'A-6']],
      ['todo', ['A-7']],
      ['done', ['A-1']],
    ])
    expect(epicTaskGroups([t('B-1', 'done')]).map((g) => g.key)).toEqual(['done'])
  })
})

describe('epicTargetRisk', () => {
  const open = { status: 'open', targetDate: '2027-01-15' }

  it('names the blocked task with the most open needs when the target is close', () => {
    expect(epicTargetRisk(open, tasks, '2027-01-05')).toEqual({
      kind: 'at_risk',
      taskKey: 'A-6',
      openNeeds: 3,
      text: 'Target at risk: A-6 needs 3 open tasks',
    })
  })

  it('says nothing when the target is far, nothing is blocked, the epic is closed or has no target', () => {
    expect(epicTargetRisk(open, tasks, '2026-12-01')).toBeNull()
    expect(epicTargetRisk(open, [t('A-2', 'in_progress')], '2027-01-10')).toBeNull()
    expect(epicTargetRisk({ ...open, status: 'closed' }, tasks, '2027-01-10')).toBeNull()
    expect(epicTargetRisk({ status: 'open', targetDate: null }, tasks, '2027-01-10')).toBeNull()
  })

  it('reports a passed target with open tasks, and nothing once all are done', () => {
    expect(epicTargetRisk(open, tasks, '2027-01-16')).toMatchObject({ kind: 'passed', open: 6 })
    expect(epicTargetRisk(open, [t('A-1', 'done')], '2027-01-16')).toBeNull()
  })

  it('counts the target day itself as close', () => {
    expect(epicTargetRisk(open, tasks, '2027-01-15')?.kind).toBe('at_risk')
  })
})

describe('epicActivityText', () => {
  it('describes each kind', () => {
    expect(epicActivityText({ kind: 'created', data: {} })).toBe('created the epic')
    expect(epicActivityText({ kind: 'status', data: { to: 'closed' } })).toBe('closed the epic')
    expect(epicActivityText({ kind: 'status', data: { to: 'open' } })).toBe('reopened the epic')
    expect(epicActivityText({ kind: 'target_date', data: { to: '2027-01-15' } })).toBe('set the target to 15 Jan 2027')
    expect(epicActivityText({ kind: 'target_date', data: { to: null } })).toBe('cleared the target date')
    expect(epicActivityText({ kind: 'lead', data: { to: 'u1' } }, () => 'Alex')).toBe('made Alex the lead')
    expect(epicActivityText({ kind: 'area', data: { toName: 'Hardware' } })).toBe('set the area to Hardware')
    expect(epicActivityText({ kind: 'parent', data: { toTitle: null } })).toBe('moved it to the top level')
  })
})
