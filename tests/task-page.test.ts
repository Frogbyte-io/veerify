import { describe, expect, it } from 'vitest'
import {
  BOARD_TASK_LIMIT,
  groupTasksForView,
  legacyTasksLocation,
  listQueryKey,
  taskListQuery,
  taskLoadMinimum,
  TASK_PAGE_SIZE,
} from '~/lib/task-page'
import { defaultViewState } from '~/lib/task-view-config'

const base = defaultViewState()
const today = '2026-12-09'

describe('taskListQuery', () => {
  it('sends the filters, sort, paging and the viewer date', () => {
    expect(taskListQuery({ ...base, assignee: 'mine' }, { today })).toEqual({
      assignee: 'mine',
      status: 'open',
      sort: 'updated',
      today,
      limit: '100',
      offset: '0',
    })
  })
  it('asks boards for recent Done tasks and the People board for people; search needs two characters', () => {
    expect(taskListQuery({ ...base, layout: 'board' }, { today }).board).toBe('1')
    const people = taskListQuery({ ...base, layout: 'people' }, { today })
    expect([people.board, people.people]).toEqual(['1', '1'])
    expect(taskListQuery(base, { today, q: 'a' }).q).toBeUndefined()
    expect(taskListQuery(base, { today, q: ' ab ' }).q).toBe('ab')
  })
  it('a change of grouping or timeline scale does not change the request', () => {
    expect(listQueryKey({ ...base, group: 'status', scale: 'month' })).toBe(listQueryKey(base))
    expect(listQueryKey({ ...base, layout: 'board' })).not.toBe(listQueryKey(base))
  })
})

describe('taskLoadMinimum', () => {
  it('caps column layouts at BOARD_TASK_LIMIT and loads one page otherwise', () => {
    expect(taskLoadMinimum('board')).toBe(BOARD_TASK_LIMIT)
    expect(taskLoadMinimum('people')).toBe(BOARD_TASK_LIMIT)
    expect(taskLoadMinimum('list')).toBe(TASK_PAGE_SIZE)
    expect(taskLoadMinimum('timeline')).toBe(TASK_PAGE_SIZE)
  })
})

describe('groupTasksForView', () => {
  const t = (id: string, projectId: string | null, extra: Record<string, unknown> = {}) => ({
    id,
    projectId,
    status: 'todo',
    number: 1,
    dueDate: null,
    labels: [],
    assignees: [],
    ...extra,
  })
  const ann = { id: 'ann', name: 'Ann' }
  const bob = { id: 'bob', name: 'Bob' }
  const tasks = [
    t('a', 'p1', { assignees: [ann, bob] }),
    t('b', 'p1', { assignees: [bob] }),
    t('c', 'p2'),
    t('d', null),
  ]
  const projects = [
    { id: 'p1', name: 'Veerify' },
    { id: 'p2', name: 'No project', isWorkspace: true },
    { id: 'personal', name: 'Personal', isPersonal: true },
  ]
  const shape = (group: string) =>
    groupTasksForView(tasks, group, projects, today).map((g) => [g.label, g.tasks.map((x) => x.id)])

  it('mine: Assigned to you, then Personal', () => {
    expect(shape('mine')).toEqual([
      ['Assigned to you', ['a', 'b', 'c']],
      ['Personal', ['d']],
    ])
  })
  it('mine: the project group says whose tasks the assignee filter shows', () => {
    const label = (assignee: string, assigneeName?: string) =>
      groupTasksForView(tasks, 'mine', projects, today, { assignee, assigneeName })[0]!.label
    expect(label('mine')).toBe('Assigned to you')
    expect(label('bob', 'Bob')).toBe('Assigned to Bob')
    expect(label('')).toBe('Project tasks')
    expect(label('none')).toBe('Unassigned')
    expect(label('ann,bob')).toBe('Project tasks')
  })
  it('assignee: a task under each of its people, Unassigned, then Personal', () => {
    expect(shape('assignee')).toEqual([
      ['Ann', ['a']],
      ['Bob', ['a', 'b']],
      ['Unassigned', ['c']],
      ['Personal', ['d']],
    ])
  })
  it('project: Personal first, No project by its name; none: one untitled group', () => {
    expect(shape('project')).toEqual([
      ['Personal', ['d']],
      ['Veerify', ['a', 'b']],
      ['No project', ['c']],
    ])
    expect(shape('none')).toEqual([['', ['a', 'b', 'c', 'd']]])
    expect(groupTasksForView([], 'none', projects, today)).toEqual([])
  })
})

describe('legacyTasksLocation', () => {
  it('My tasks keeps its filters; an explicit me is kept as mine, anyone means no filter', () => {
    expect(
      legacyTasksLocation('/tasks/mine', { assignee: 'me', project: 'p1', status: 'todo', layout: 'board' }, null)
    ).toEqual({
      path: '/tasks',
      query: { view: 'my', project: 'p1', status: 'todo', layout: 'board', assignee: 'mine' },
    })
    expect(legacyTasksLocation('/tasks/mine', { assignee: 'anyone', view: 'v1' }, null)).toEqual({
      path: '/tasks',
      query: { view: 'v1', assignee: '' },
    })
  })
  it('Personal becomes All tasks filtered to Personal, keeping its board, filters and New task', () => {
    expect(legacyTasksLocation('/tasks/personal', { new: '1' }, 'p1')).toEqual({
      path: '/tasks',
      query: { view: 'all', project: 'personal', status: '', group: 'none', layout: 'board', new: '1' },
    })
    expect(legacyTasksLocation('/tasks/personal/', { layout: 'timeline', due: 'overdue' }, null)).toEqual({
      path: '/tasks',
      query: { view: 'all', project: 'personal', status: '', layout: 'timeline', due: 'overdue', group: 'none' },
    })
  })
  it('an old All projects link (All projects active) becomes All tasks with its filters', () => {
    expect(legacyTasksLocation('/tasks', { layout: 'timeline', assignee: 'anyone' }, 'all')).toEqual({
      path: '/tasks',
      query: { view: 'all', status: '', layout: 'timeline', assignee: '' },
    })
    expect(legacyTasksLocation('/tasks', {}, 'all')).toBeNull()
    expect(legacyTasksLocation('/tasks/mine', { view: 'v1', assignee: 'me' }, null)).toEqual({
      path: '/tasks',
      query: { view: 'v1', assignee: 'mine' },
    })
  })
  it('an old project board link becomes All tasks filtered to the active project, any status', () => {
    expect(legacyTasksLocation('/tasks', { epic: 'e1' }, 'p1')).toEqual({
      path: '/tasks',
      query: { view: 'all', project: 'p1', status: '', epic: 'e1', group: 'none', layout: 'board' },
    })
    // The old board's list without `group` was ungrouped, not grouped by project like All tasks.
    expect(legacyTasksLocation('/tasks', { layout: 'list' }, 'p1')).toEqual({
      path: '/tasks',
      query: { view: 'all', project: 'p1', status: '', layout: 'list', group: 'none' },
    })
    expect(legacyTasksLocation('/tasks', { layout: 'list', assignee: 'me', group: 'label' }, 'p1')).toEqual({
      path: '/tasks',
      query: { view: 'all', project: 'p1', status: '', layout: 'list', assignee: 'mine', group: 'label' },
    })
  })
  it('leaves new URLs, view links, plain /tasks and All projects alone', () => {
    expect(legacyTasksLocation('/tasks', {}, 'p1')).toBeNull()
    expect(legacyTasksLocation('/tasks', { view: 'v1', layout: 'list' }, 'p1')).toBeNull()
    expect(legacyTasksLocation('/tasks', { project: 'p1', epic: 'e1' }, 'p1')).toBeNull()
    expect(legacyTasksLocation('/tasks', { layout: 'board' }, null)).toBeNull()
    expect(legacyTasksLocation('/tasks/VEER-1', {}, 'p1')).toBeNull()
  })
})
