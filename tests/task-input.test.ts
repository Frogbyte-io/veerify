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
