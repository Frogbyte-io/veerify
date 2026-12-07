import { describe, expect, it } from 'vitest'
import {
  applyViewQuery,
  changedViewKeys,
  defaultViewState,
  parseViewConfig,
  viewConfigFromState,
  viewQuery,
  viewStateFromConfig,
} from '~/lib/task-views'

describe('defaultViewState', () => {
  it('has the page defaults of each scope', () => {
    expect(defaultViewState('project')).toEqual({ layout: 'board', assignee: '', type: '', priority: '', epic: '' })
    expect(defaultViewState('all')).toEqual({ assignee: '', type: '', priority: '' })
    expect(defaultViewState('mine')).toEqual({ assignee: 'me', project: '', status: '', type: '', group: 'project' })
  })
})

describe('parseViewConfig', () => {
  it('keeps known values, drops unknown keys and defaults bad values', () => {
    expect(
      parseViewConfig('project', {
        layout: 'timeline',
        grouping: 'status',
        filters: { type: 'nope', epic: 'e1', assignee: 'me', x: '1' },
        properties: ['key', 'secret', 'key', 3],
      })
    ).toEqual({
      layout: 'board',
      grouping: 'none',
      filters: { assignee: 'me', type: '', priority: '', epic: 'e1' },
      properties: ['key'],
    })
  })

  it('stores the fixed layout and grouping of All projects and the grouping of My tasks', () => {
    expect(parseViewConfig('all', { layout: 'board', filters: { priority: 'high' } })).toEqual({
      layout: 'list',
      grouping: 'project',
      filters: { assignee: '', type: '', priority: 'high' },
      properties: [],
    })
    expect(parseViewConfig('mine', { grouping: 'status', filters: { assignee: 'u1', status: 'todo' } })).toEqual({
      layout: 'list',
      grouping: 'status',
      filters: { assignee: 'me', project: '', status: 'todo', type: '' },
      properties: [],
    })
  })

  it('survives junk', () => {
    expect(parseViewConfig('mine', null)).toEqual(viewConfigFromState('mine', defaultViewState('mine')))
    expect(parseViewConfig('project', { filters: 'x' }).filters.type).toBe('')
  })

  it('round-trips a page state', () => {
    const state = { layout: 'list', assignee: 'me', type: 'bug', priority: 'high', epic: 'none' }
    expect(viewStateFromConfig('project', viewConfigFromState('project', state))).toEqual(state)
    const mine = { assignee: 'anyone', project: 'personal', status: 'done', type: '', group: 'status' }
    expect(viewStateFromConfig('mine', viewConfigFromState('mine', mine))).toEqual(mine)
  })
})

describe('applyViewQuery', () => {
  const base = { layout: 'list', assignee: 'me', type: 'bug', priority: '', epic: '' }

  it('takes the base for keys the URL does not carry', () => {
    expect(applyViewQuery('project', base, {})).toEqual(base)
  })

  it('lets an empty value clear what the view set', () => {
    expect(applyViewQuery('project', base, { type: '', assignee: '' })).toMatchObject({ type: '', assignee: '' })
  })

  it('keeps the base for a value the field does not accept', () => {
    expect(applyViewQuery('project', base, { priority: 'zzz', layout: 'grid', type: ['task'] })).toEqual(base)
    expect(applyViewQuery('mine', defaultViewState('mine'), { assignee: '' }).assignee).toBe('me')
  })

  it('keeps me literal: it means whoever is looking', () => {
    expect(applyViewQuery('mine', defaultViewState('mine'), { assignee: 'me' }).assignee).toBe('me')
    expect(applyViewQuery('all', defaultViewState('all'), { assignee: 'me' }).assignee).toBe('me')
  })

  it('ignores keys of other scopes and the view key', () => {
    expect(applyViewQuery('all', defaultViewState('all'), { view: 'v1', epic: 'e1', layout: 'list' })).toEqual(
      defaultViewState('all')
    )
  })
})

describe('changedViewKeys and viewQuery', () => {
  const base = { layout: 'board', assignee: '', type: 'bug', priority: '', epic: '' }

  it('finds nothing for an unchanged view', () => {
    expect(changedViewKeys('project', base, base)).toEqual([])
    expect(viewQuery('project', base, base, 'v1')).toEqual({ view: 'v1' })
  })

  it('lists changed keys and writes them, a cleared one as empty', () => {
    const state = { ...base, assignee: 'me', type: '' }
    expect(changedViewKeys('project', state, base)).toEqual(['assignee', 'type'])
    expect(viewQuery('project', state, base, 'v1')).toEqual({ view: 'v1', assignee: 'me', type: '' })
  })

  it('round-trips through applyViewQuery', () => {
    const state = { ...base, layout: 'list', type: '', priority: 'urgent' }
    expect(applyViewQuery('project', base, viewQuery('project', state, base, 'v1'))).toEqual(state)
  })

  it('omits the view key on the default tab', () => {
    const defaults = defaultViewState('mine')
    expect(viewQuery('mine', { ...defaults, group: 'status' }, defaults, null)).toEqual({ group: 'status' })
  })
})
