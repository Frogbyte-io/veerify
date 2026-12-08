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
    expect(defaultViewState('project')).toEqual({
      layout: 'board',
      assignee: '',
      type: '',
      priority: '',
      epic: '',
      due: '',
      scale: 'week',
      lanes: 'epic',
    })
    expect(defaultViewState('all')).toEqual({
      layout: 'list',
      assignee: '',
      type: '',
      priority: '',
      due: '',
      scale: 'week',
      lanes: 'project',
    })
    expect(defaultViewState('mine')).toEqual({
      layout: 'list',
      assignee: 'me',
      project: '',
      status: '',
      type: '',
      due: '',
      group: 'project',
      scale: 'week',
      lanes: 'project',
    })
  })
})

describe('parseViewConfig', () => {
  it('keeps known values, drops unknown keys and defaults bad values', () => {
    expect(
      parseViewConfig('project', {
        layout: 'gantt',
        grouping: 'status',
        filters: { type: 'nope', epic: 'e1', assignee: 'me', due: 'soon', x: '1' },
        properties: ['key', 'secret', 'key', 3],
        timeline: { scale: 'year', lanes: 'assignee', x: 1 },
      })
    ).toEqual({
      layout: 'board',
      grouping: 'none',
      filters: { assignee: 'me', type: '', priority: '', epic: 'e1', due: '' },
      properties: ['key'],
      timeline: { scale: 'week', lanes: 'assignee' },
    })
  })

  it('takes the timeline layout, scale and lanes on every scope', () => {
    const timeline = { layout: 'timeline', timeline: { scale: 'month', lanes: 'assignee' } }
    expect(parseViewConfig('project', timeline)).toMatchObject(timeline)
    expect(parseViewConfig('all', timeline)).toMatchObject(timeline)
    expect(parseViewConfig('mine', timeline)).toMatchObject(timeline)
    // Lanes belong to their page: a project groups by epic, the cross-project pages by project.
    expect(parseViewConfig('project', { timeline: { lanes: 'project' } }).timeline.lanes).toBe('epic')
    expect(parseViewConfig('all', { timeline: { lanes: 'epic' } }).timeline.lanes).toBe('project')
  })

  it('stores the fixed grouping of All projects and the grouping of My tasks; the board on every page (09B)', () => {
    expect(parseViewConfig('all', { layout: 'board', filters: { priority: 'high' } })).toEqual({
      layout: 'board',
      grouping: 'project',
      filters: { assignee: '', type: '', priority: 'high', due: '' },
      properties: [],
      timeline: { scale: 'week', lanes: 'project' },
    })
    expect(
      parseViewConfig('mine', { grouping: 'due', filters: { assignee: 'u1', status: 'todo', due: 'overdue' } })
    ).toEqual({
      layout: 'list',
      grouping: 'due',
      filters: { assignee: 'me', project: '', status: 'todo', type: '', due: 'overdue' },
      properties: [],
      timeline: { scale: 'week', lanes: 'project' },
    })
  })

  it('survives junk', () => {
    expect(parseViewConfig('mine', null)).toEqual(viewConfigFromState('mine', defaultViewState('mine')))
    expect(parseViewConfig('project', { filters: 'x' }).filters.type).toBe('')
  })

  it('round-trips a page state', () => {
    const state = {
      layout: 'timeline',
      assignee: 'me',
      type: 'bug',
      priority: 'high',
      epic: 'none',
      due: 'today',
      scale: 'month',
      lanes: 'assignee',
    }
    expect(viewStateFromConfig('project', viewConfigFromState('project', state))).toEqual(state)
    const mine = {
      layout: 'timeline',
      assignee: 'anyone',
      project: 'personal',
      status: 'done',
      type: '',
      due: 'none',
      group: 'due',
      scale: 'week',
      lanes: 'assignee',
    }
    expect(viewStateFromConfig('mine', viewConfigFromState('mine', mine))).toEqual(mine)
  })
})

describe('applyViewQuery', () => {
  const base = {
    layout: 'list',
    assignee: 'me',
    type: 'bug',
    priority: '',
    epic: '',
    due: '',
    scale: 'week',
    lanes: 'epic',
  }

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
    expect(applyViewQuery('all', defaultViewState('all'), { view: 'v1', epic: 'e1', layout: 'nope' })).toEqual(
      defaultViewState('all')
    )
    expect(applyViewQuery('mine', defaultViewState('mine'), { layout: 'board' }).layout).toBe('board')
  })
})

describe('changedViewKeys and viewQuery', () => {
  const base = {
    layout: 'board',
    assignee: '',
    type: 'bug',
    priority: '',
    epic: '',
    due: '',
    scale: 'week',
    lanes: 'epic',
  }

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
    const state = { ...base, layout: 'timeline', type: '', priority: 'urgent', due: 'next7', scale: 'month' }
    expect(applyViewQuery('project', base, viewQuery('project', state, base, 'v1'))).toEqual(state)
  })

  it('omits the view key on the default tab', () => {
    const defaults = defaultViewState('mine')
    expect(viewQuery('mine', { ...defaults, group: 'status' }, defaults, null)).toEqual({ group: 'status' })
  })
})
