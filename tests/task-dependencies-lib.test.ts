import { describe, expect, it } from 'vitest'
import {
  completionMessage,
  dependencyChip,
  nowReady,
  readinessOf,
  type TaskDependencyRef,
} from '~/lib/task-dependencies'

const ref = (key: string, status: string, readiness: TaskDependencyRef['readiness'] = null): TaskDependencyRef => ({
  id: key,
  key,
  title: key,
  status: status as TaskDependencyRef['status'],
  projectId: 'p1',
  readiness,
})

describe('readinessOf', () => {
  it('follows the readiness table', () => {
    expect(readinessOf('todo', 0)).toBe('ready')
    expect(readinessOf('todo', 2)).toBe('blocked')
    expect(readinessOf('backlog', 1)).toBe('blocked')
    expect(readinessOf('backlog', 0)).toBeNull()
    for (const status of ['in_progress', 'waiting', 'review', 'done']) expect(readinessOf(status, 3)).toBeNull()
  })
})

describe('dependencyChip', () => {
  it('says what a ready task unlocks, counting open tasks only', () => {
    const chip = dependencyChip({
      readiness: 'ready',
      needs: [],
      unlocks: [ref('A-2', 'todo'), ref('A-3', 'done'), ref('A-4', 'backlog')],
      needsHidden: 0,
    })
    expect(chip).toEqual({ kind: 'ready', text: 'Ready · unlocks 2' })
    expect(dependencyChip({ readiness: 'ready', needs: [], unlocks: [], needsHidden: 0 })?.text).toBe('Ready')
  })

  it('names the first open need and counts the rest, hidden ones too', () => {
    const needs = [ref('A-1', 'done'), ref('A-5', 'todo'), ref('A-6', 'in_progress')]
    expect(dependencyChip({ readiness: 'blocked', needs, unlocks: [], needsHidden: 1 })?.text).toBe('Needs A-5 +2')
    expect(dependencyChip({ readiness: 'blocked', needs: [], unlocks: [], needsHidden: 1 })?.text).toBe(
      'Needs a hidden task'
    )
    expect(dependencyChip({ readiness: 'blocked', needs: [], unlocks: [], needsHidden: 3 })?.text).toBe('Needs 3 tasks')
    expect(dependencyChip({ readiness: null, needs, unlocks: [], needsHidden: 0 })).toBeNull()
  })
})

describe('completion', () => {
  it('lists the unlocked tasks that are ready now', () => {
    const unlocks = [ref('A-2', 'todo', 'ready'), ref('A-3', 'todo', 'blocked'), ref('A-4', 'backlog', null)]
    expect(nowReady({ status: 'done', unlocks }).map((r) => r.key)).toEqual(['A-2'])
    expect(nowReady({ status: 'todo', unlocks })).toEqual([])
    expect(completionMessage({ key: 'A-1', status: 'done', unlocks })).toBe('A-1 done · A-2 now ready')
    expect(completionMessage({ key: 'A-1', status: 'done', unlocks: [] })).toBe('A-1 done')
  })
})
