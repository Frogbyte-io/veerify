import { describe, expect, it } from 'vitest'
import { projectEntryState, projectPresetOf, projectPresetQuery, taskEntryOf } from '~/lib/task-entry'
import { changedViewKeys } from '~/lib/task-view-config'

describe('taskEntryOf', () => {
  it('is the project entry for one project without a view', () => {
    expect(taskEntryOf({ project: 'p1' })).toBe('project')
    expect(taskEntryOf({ project: 'none', layout: 'list' })).toBe('project')
    expect(taskEntryOf({ project: 'active' })).toBe('project')
  })

  it('is My tasks otherwise', () => {
    expect(taskEntryOf({})).toBe('mine')
    expect(taskEntryOf({ project: 'personal' })).toBe('mine')
    expect(taskEntryOf({ project: 'p1', view: 'all' })).toBe('mine')
    expect(taskEntryOf({ project: '' })).toBe('mine')
  })
})

describe('project entry state and presets', () => {
  it('opens on the board until a layout is remembered', () => {
    expect(projectEntryState('p1')).toMatchObject({ project: 'p1', layout: 'board', group: 'none', status: 'open' })
    expect(projectEntryState('p1', 'timeline').layout).toBe('timeline')
    expect(projectEntryState('p1', 'map').layout).toBe('board')
  })

  it('tells presets from unsaved changes', () => {
    const base = projectEntryState('p1')
    const mine = { ...base, assignee: 'mine' }
    expect(projectPresetOf(base, [])).toEqual({ kind: 'all' })
    expect(projectPresetOf(mine, changedViewKeys(mine, base))).toEqual({ kind: 'mine' })
    const epic = { ...base, epic: 'e1' }
    expect(projectPresetOf(epic, changedViewKeys(epic, base))).toEqual({ kind: 'epic', epicId: 'e1' })
    const other = { ...base, priority: 'high' }
    expect(projectPresetOf(other, changedViewKeys(other, base))).toBeNull()
    const both = { ...base, assignee: 'mine', epic: 'e1' }
    expect(projectPresetOf(both, changedViewKeys(both, base))).toBeNull()
  })

  it('writes presets as project entry links', () => {
    expect(projectPresetQuery('p1', { kind: 'all' })).toEqual({ project: 'p1' })
    expect(projectPresetQuery('p1', { kind: 'mine' })).toEqual({ project: 'p1', assignee: 'mine' })
    expect(projectPresetQuery('p1', { kind: 'epic', epicId: 'e1' })).toEqual({ project: 'p1', epic: 'e1' })
  })
})
