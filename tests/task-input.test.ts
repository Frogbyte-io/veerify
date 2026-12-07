import { describe, expect, it } from 'vitest'

import {
  createTaskSchema,
  listTasksQuerySchema,
  moveTaskSchema,
  updateTaskSchema,
  updateTaskSettingsSchema,
} from '../server/utils/task-input'

describe('task input', () => {
  it('rejects an empty title', () => {
    expect(createTaskSchema.safeParse({ title: '   ' }).success).toBe(false)
  })

  it('rejects a 301-character title', () => {
    expect(createTaskSchema.safeParse({ title: 'a'.repeat(301) }).success).toBe(false)
    expect(createTaskSchema.safeParse({ title: 'a'.repeat(300) }).success).toBe(true)
  })

  it('trims the title', () => {
    expect(createTaskSchema.parse({ title: '  Fix it  ' }).title).toBe('Fix it')
  })

  it('rejects an unknown status', () => {
    expect(createTaskSchema.safeParse({ title: 'Fix', status: 'closed' }).success).toBe(false)
    expect(moveTaskSchema.safeParse({ status: 'closed' }).success).toBe(false)
  })

  it('rejects duplicate assignee ids', () => {
    expect(createTaskSchema.safeParse({ title: 'Fix', assigneeIds: ['u1', 'u1'] }).success).toBe(false)
    expect(updateTaskSchema.safeParse({ assigneeIds: ['u1', 'u1'] }).success).toBe(false)
  })

  it('takes start and due dates as existing calendar dates, start on or before due, null to clear', () => {
    expect(createTaskSchema.parse({ title: 'x', startDate: '2024-02-29', dueDate: '2024-03-01' })).toMatchObject({
      startDate: '2024-02-29',
      dueDate: '2024-03-01',
    })
    expect(createTaskSchema.safeParse({ title: 'x', dueDate: '2025-02-29' }).success).toBe(false)
    expect(createTaskSchema.safeParse({ title: 'x', dueDate: '2025-3-1' }).success).toBe(false)
    // Postgres has no year 0.
    expect(createTaskSchema.safeParse({ title: 'x', dueDate: '0000-01-01' }).success).toBe(false)
    expect(createTaskSchema.safeParse({ title: 'x', startDate: '2025-03-02', dueDate: '2025-03-01' }).success).toBe(
      false
    )
    expect(updateTaskSchema.safeParse({ startDate: '2025-03-02', dueDate: '2025-03-01' }).success).toBe(false)
    expect(updateTaskSchema.parse({ startDate: null })).toEqual({ startDate: null })
    // One side alone is checked by the service against the stored other side.
    expect(updateTaskSchema.safeParse({ startDate: '2025-03-02' }).success).toBe(true)
  })

  it('rejects an empty update object', () => {
    expect(updateTaskSchema.safeParse({}).success).toBe(false)
    expect(updateTaskSettingsSchema.safeParse({}).success).toBe(false)
  })

  it('accepts a comma list of statuses in the list query', () => {
    expect(listTasksQuerySchema.parse({ status: 'todo,done' }).status).toEqual(['todo', 'done'])
    expect(listTasksQuerySchema.safeParse({ status: 'todo,closed' }).success).toBe(false)
  })

  it('limits done retention to 1..365 days', () => {
    expect(updateTaskSettingsSchema.safeParse({ doneRetentionDays: 0 }).success).toBe(false)
    expect(updateTaskSettingsSchema.safeParse({ doneRetentionDays: 1 }).success).toBe(true)
    expect(updateTaskSettingsSchema.safeParse({ doneRetentionDays: 365 }).success).toBe(true)
    expect(updateTaskSettingsSchema.safeParse({ doneRetentionDays: 366 }).success).toBe(false)
  })
})

describe('epic input', () => {
  it('rejects an empty title and an impossible target date', async () => {
    const { createEpicSchema, updateEpicSchema } = await import('../server/utils/task-input')
    expect(createEpicSchema.safeParse({ title: ' ' }).success).toBe(false)
    expect(createEpicSchema.safeParse({ title: 'Launch', targetDate: '2026-13-01' }).success).toBe(false)
    expect(createEpicSchema.safeParse({ title: 'Launch', targetDate: '2026-02-30' }).success).toBe(false)
    expect(createEpicSchema.safeParse({ title: 'Launch', targetDate: '2026-12-31' }).success).toBe(true)
    expect(updateEpicSchema.safeParse({}).success).toBe(false)
    expect(updateEpicSchema.safeParse({ targetDate: null }).success).toBe(true)
  })

  it('does not accept feedbackId on update, also next to a valid field', async () => {
    const { updateTaskSchema } = await import('../server/utils/task-input')
    expect(updateTaskSchema.safeParse({ feedbackId: 'f1' }).success).toBe(false)
    expect(updateTaskSchema.safeParse({ title: 'Renamed', feedbackId: 'f1' }).success).toBe(false)
    expect(updateTaskSchema.safeParse({ title: 'Renamed' }).success).toBe(true)
  })
})

describe('task link input', () => {
  it('accepts http and https URLs only', async () => {
    const { addTaskLinkSchema } = await import('../server/utils/task-input')
    expect(addTaskLinkSchema.safeParse({ url: 'https://example.com/x' }).success).toBe(true)
    expect(addTaskLinkSchema.safeParse({ url: 'http://example.com' }).success).toBe(true)
    expect(addTaskLinkSchema.safeParse({ url: 'javascript:alert(1)' }).success).toBe(false)
    expect(addTaskLinkSchema.safeParse({ url: 'not a url' }).success).toBe(false)
    expect(addTaskLinkSchema.safeParse({ url: 'https://x.y', kind: 'pr' }).success).toBe(false)
  })
})

describe('comment input', () => {
  it('rejects an empty comment and an empty patch', async () => {
    const { createTaskCommentSchema, updateTaskCommentSchema } = await import('../server/utils/task-input')
    expect(createTaskCommentSchema.safeParse({ body: '  ' }).success).toBe(false)
    expect(createTaskCommentSchema.safeParse({ body: 'a'.repeat(20001) }).success).toBe(false)
    expect(createTaskCommentSchema.safeParse({ body: 'ok', internal: true }).success).toBe(true)
    expect(updateTaskCommentSchema.safeParse({}).success).toBe(false)
  })
})

describe('cross-project query input', () => {
  it('My tasks defaults to assigned to me, 200 per page', async () => {
    const { myTasksQuerySchema } = await import('~/server/utils/task-input')
    expect(myTasksQuerySchema.parse({})).toEqual({ assignee: 'me', limit: 200, offset: 0 })
    expect(myTasksQuerySchema.parse({ status: 'todo,done', limit: '5', offset: '10', project: 'personal' })).toEqual({
      assignee: 'me',
      status: ['todo', 'done'],
      limit: 5,
      offset: 10,
      project: 'personal',
    })
    expect(myTasksQuerySchema.safeParse({ limit: '501' }).success).toBe(false)
    expect(myTasksQuerySchema.safeParse({ assignee: 'u1' }).success).toBe(false)
  })

  it('All projects takes the board filters and paging, no epic', async () => {
    const { allTasksQuerySchema } = await import('~/server/utils/task-input')
    expect(allTasksQuerySchema.parse({ board: '1', assignee: 'me' })).toEqual({
      board: '1',
      assignee: 'me',
      limit: 200,
      offset: 0,
    })
    expect(allTasksQuerySchema.parse({ epic: 'e1' })).not.toHaveProperty('epic')
  })
})

describe('task view input', () => {
  it('needs projectId for a project view and refuses it otherwise', async () => {
    const { createTaskViewSchema, taskViewListQuerySchema } = await import('../server/utils/task-input')
    expect(taskViewListQuerySchema.safeParse({ scope: 'project' }).success).toBe(false)
    expect(taskViewListQuerySchema.safeParse({ scope: 'project', projectId: 'p1' }).success).toBe(true)
    expect(taskViewListQuerySchema.safeParse({ scope: 'mine', projectId: 'p1' }).success).toBe(false)
    expect(taskViewListQuerySchema.safeParse({ scope: 'other' }).success).toBe(false)
    expect(createTaskViewSchema.safeParse({ scope: 'all', name: 'x', config: {} }).data?.visibility).toBe('private')
  })

  it('bounds the name and needs a change on update', async () => {
    const { createTaskViewSchema, updateTaskViewSchema } = await import('../server/utils/task-input')
    expect(createTaskViewSchema.safeParse({ scope: 'all', name: 'a'.repeat(61), config: {} }).success).toBe(false)
    expect(createTaskViewSchema.safeParse({ scope: 'all', name: '  ', config: {} }).success).toBe(false)
    expect(updateTaskViewSchema.safeParse({}).success).toBe(false)
    expect(updateTaskViewSchema.safeParse({ visibility: 'everyone' }).success).toBe(false)
    expect(updateTaskViewSchema.safeParse({ config: { properties: ['secret'] } }).success).toBe(false)
  })
})
