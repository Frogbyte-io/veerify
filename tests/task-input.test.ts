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
