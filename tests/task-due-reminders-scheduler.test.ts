import { beforeEach, describe, expect, it, vi } from 'vitest'

const runs = vi.hoisted(() => ({ due: vi.fn(), custom: vi.fn() }))
vi.mock('~/server/services/tasks/reminders', () => ({ runTaskDueReminders: runs.due }))
vi.mock('~/server/services/tasks/custom-reminders', () => ({ runCustomTaskReminders: runs.custom }))

import { taskDueRemindersTask } from '~/server/services/scheduler/tasks/task-due-reminders'

describe('tasks:due-reminders job', () => {
  beforeEach(() => {
    runs.due.mockReset()
    runs.custom.mockReset()
  })

  it('runs both passes', async () => {
    runs.due.mockResolvedValue({ sent: 1 })
    runs.custom.mockResolvedValue({ sent: 2 })
    await expect(taskDueRemindersTask.handler()).resolves.toEqual({ due: { sent: 1 }, custom: { sent: 2 } })
  })

  it('still sends custom reminders when the due-date pass fails, then reports the failure', async () => {
    runs.due.mockRejectedValue(new Error('due pass failed'))
    runs.custom.mockResolvedValue({ sent: 2 })
    await expect(taskDueRemindersTask.handler()).rejects.toThrow('due pass failed')
    expect(runs.custom).toHaveBeenCalledTimes(1)
  })
})
