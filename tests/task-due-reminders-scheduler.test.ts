import { beforeEach, describe, expect, it, vi } from 'vitest'

import { taskDueRemindersTask } from '~/server/services/scheduler/tasks/task-due-reminders'

const runs = vi.hoisted(() => ({ due: vi.fn(), custom: vi.fn(), waiting: vi.fn() }))
vi.mock('~/server/services/tasks/reminders', () => ({ runTaskDueReminders: runs.due }))
vi.mock('~/server/services/tasks/custom-reminders', () => ({ runCustomTaskReminders: runs.custom }))
vi.mock('~/server/services/tasks/waiting', () => ({ runWaitingWake: runs.waiting }))

describe('tasks:due-reminders job', () => {
  beforeEach(() => {
    runs.due.mockReset()
    runs.custom.mockReset()
    runs.waiting.mockReset()
    runs.waiting.mockResolvedValue({ woken: 0 })
  })

  it('runs every pass', async () => {
    runs.due.mockResolvedValue({ sent: 1 })
    runs.custom.mockResolvedValue({ sent: 2 })
    runs.waiting.mockResolvedValue({ woken: 3 })
    await expect(taskDueRemindersTask.handler()).resolves.toEqual({
      due: { sent: 1 },
      custom: { sent: 2 },
      waiting: { woken: 3 },
    })
  })

  it('still brings Waiting tasks back when a reminder pass fails', async () => {
    runs.due.mockRejectedValue(new Error('due pass failed'))
    runs.custom.mockResolvedValue({ sent: 0 })
    await expect(taskDueRemindersTask.handler()).rejects.toThrow('due pass failed')
    expect(runs.waiting).toHaveBeenCalledTimes(1)
  })

  it('still sends custom reminders when the due-date pass fails, then reports the failure', async () => {
    runs.due.mockRejectedValue(new Error('due pass failed'))
    runs.custom.mockResolvedValue({ sent: 2 })
    await expect(taskDueRemindersTask.handler()).rejects.toThrow('due pass failed')
    expect(runs.custom).toHaveBeenCalledTimes(1)
  })
})
