import { describe, expect, it } from 'vitest'
import {
  applyViewQuery,
  builtinViewConfig,
  changedViewKeys,
  defaultViewState,
  listFiltersFromState,
  migrateLegacyViewConfig,
  parseViewConfig,
  viewConfigFromState,
  viewQuery,
  viewStateFromConfig,
} from '~/lib/task-view-config'

const base = defaultViewState()

describe('the one view config', () => {
  it('has open tasks in a list by default', () => {
    expect(base).toEqual({
      layout: 'list',
      group: 'none',
      sort: 'updated',
      project: '',
      assignee: '',
      status: 'open',
      labels: '',
      type: '',
      priority: '',
      due: '',
      readiness: '',
      area: '',
      epic: '',
      scale: 'week',
      lanes: 'project',
    })
  })

  it('round-trips a state through the stored shape', () => {
    const state = {
      ...base,
      layout: 'people',
      group: 'label',
      sort: 'due',
      project: 'p1',
      assignee: 'u2',
      status: 'done',
      labels: 'b,a',
      epic: 'e1',
      scale: 'month',
      lanes: 'epic',
    }
    const config = viewConfigFromState(state, ['key', 'nope', 'key'])
    expect(config).toEqual({
      layout: 'people',
      grouping: 'label',
      sort: 'due',
      filters: {
        project: 'p1',
        assignee: 'u2',
        status: 'done',
        labels: 'a,b',
        type: '',
        priority: '',
        due: '',
        readiness: '',
        area: '',
        epic: 'e1',
      },
      properties: ['key'],
      timeline: { scale: 'month', lanes: 'epic' },
    })
    expect(viewStateFromConfig(config)).toEqual({ ...state, labels: 'a,b' })
  })

  it('falls back to defaults for anything unknown or invalid', () => {
    expect(viewStateFromConfig(null)).toEqual(base)
    expect(
      viewStateFromConfig({
        layout: 'gallery',
        grouping: 'moon',
        sort: 'random',
        filters: { status: 'closed', labels: 'none,a', type: 'epic', project: 'a,b', assignee: 42 },
        timeline: { scale: 'year', lanes: 'type' },
      })
    ).toEqual(base)
  })

  it('accepts Personal, No project, mine and unassigned', () => {
    const state = viewStateFromConfig({ filters: { project: 'personal', assignee: 'mine' } })
    expect([state.project, state.assignee]).toEqual(['personal', 'mine'])
    const other = viewStateFromConfig({ filters: { project: 'none', assignee: 'none', status: '' } })
    expect([other.project, other.assignee, other.status]).toEqual(['none', 'none', ''])
  })

  it('is canonical: the same state gives the same config whatever was sent', () => {
    expect(parseViewConfig({ filters: { labels: 'c, a,a' } })).toEqual(parseViewConfig({ filters: { labels: 'a,c' } }))
  })
})

describe('URL and view', () => {
  it('applies URL keys over the view, an empty value clears, an invalid one keeps the view', () => {
    const view = { ...base, assignee: 'mine', group: 'mine' }
    const state = applyViewQuery(view, { assignee: '', layout: 'board', status: 'closed', ignored: 'x' })
    expect(state.assignee).toBe('')
    expect(state.layout).toBe('board')
    expect(state.status).toBe('open')
    expect(changedViewKeys(state, view)).toEqual(['layout', 'assignee'])
    expect(viewQuery(state, view, 'my')).toEqual({ view: 'my', layout: 'board', assignee: '' })
  })
})

describe('list filters', () => {
  it('sends what is set, any status as any, and an epic only with one project (No project counts)', () => {
    expect(listFiltersFromState(base)).toEqual({ status: 'open' })
    expect(listFiltersFromState({ ...base, status: '', epic: 'e1', assignee: 'mine' })).toEqual({
      assignee: 'mine',
      status: 'any',
    })
    expect(listFiltersFromState({ ...base, project: 'p1', epic: 'e1' })).toEqual({
      project: 'p1',
      status: 'open',
      epic: 'e1',
    })
    expect(listFiltersFromState({ ...base, project: 'none', epic: 'none' })).toEqual({
      project: 'none',
      status: 'open',
      epic: 'none',
    })
    expect(listFiltersFromState({ ...base, project: 'personal', epic: 'e1' })).toEqual({
      project: 'personal',
      status: 'open',
    })
  })
})

describe('built-in views', () => {
  it('My tasks: mine, open, list, grouped Assigned to you / Personal; All tasks: open, grouped by project', () => {
    const my = viewStateFromConfig(builtinViewConfig('my'))
    expect([my.assignee, my.status, my.layout, my.group, my.project]).toEqual(['mine', 'open', 'list', 'mine', ''])
    const all = viewStateFromConfig(builtinViewConfig('all'))
    expect([all.assignee, all.status, all.layout, all.group, all.project]).toEqual(['', 'open', 'list', 'project', ''])
  })
})

describe('migrating Stage 04 views', () => {
  const stored = (layout: string, grouping: string, filters: Record<string, string>, lanes = 'project') => ({
    layout,
    grouping,
    filters,
    properties: ['key'],
    timeline: { scale: 'month', lanes },
  })

  it('a project view becomes a view filtered to its project, any status, me → mine', () => {
    const config = migrateLegacyViewConfig(
      'project',
      'p1',
      stored(
        'board',
        'label',
        { assignee: 'me', type: 'bug', priority: 'high', epic: 'e1', due: 'overdue', labels: 'l2,l1' },
        'epic'
      )
    )
    expect(config).toEqual({
      layout: 'board',
      grouping: 'label',
      sort: 'updated',
      filters: {
        project: 'p1',
        assignee: 'mine',
        status: '',
        labels: 'l1,l2',
        type: 'bug',
        priority: 'high',
        due: 'overdue',
        readiness: '',
        area: '',
        epic: 'e1',
      },
      properties: ['key'],
      timeline: { scale: 'month', lanes: 'epic' },
    })
  })

  it('a project view keeps a person, unassigned and anyone', () => {
    for (const assignee of ['u2', 'none', '']) {
      expect(migrateLegacyViewConfig('project', 'p1', stored('list', 'none', { assignee })).filters.assignee).toBe(
        assignee
      )
    }
  })

  it('an All projects view shows any project and any status, grouped by project', () => {
    const config = migrateLegacyViewConfig(
      'all',
      null,
      stored('timeline', 'project', { assignee: 'u2', type: 'story', due: 'next7' }, 'assignee')
    )
    expect(config.layout).toBe('timeline')
    expect(config.grouping).toBe('project')
    expect(config.filters).toMatchObject({ project: '', assignee: 'u2', status: '', type: 'story', due: 'next7' })
    expect(config.timeline).toEqual({ scale: 'month', lanes: 'assignee' })
  })

  it('a My tasks view keeps its project, status and grouping; anyone → no filter', () => {
    const personal = migrateLegacyViewConfig(
      'mine',
      null,
      stored('list', 'status', { assignee: 'me', project: 'personal', status: 'in_progress' })
    )
    expect(personal.grouping).toBe('status')
    expect(personal.filters).toMatchObject({ project: 'personal', assignee: 'mine', status: 'in_progress' })
    const anyone = migrateLegacyViewConfig('mine', null, stored('board', 'project', { assignee: 'anyone', status: '' }))
    expect(anyone.layout).toBe('board')
    expect(anyone.filters).toMatchObject({ project: '', assignee: '', status: '' })
    const unassigned = migrateLegacyViewConfig('mine', null, stored('list', 'due', { assignee: 'none', project: 'p3' }))
    expect(unassigned.filters).toMatchObject({ project: 'p3', assignee: 'none', status: '' })
    expect(unassigned.grouping).toBe('due')
  })

  it('drops an epic or labels a cross-project view could not have had, and survives junk', () => {
    const config = migrateLegacyViewConfig('mine', null, stored('list', 'project', { epic: 'e1', labels: 'l1' }))
    expect([config.filters.epic, config.filters.labels]).toEqual(['', ''])
    expect(migrateLegacyViewConfig('all', null, 'junk').filters.status).toBe('')
  })
})
