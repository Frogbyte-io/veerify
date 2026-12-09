import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiErrorMessage } from '../lib/api-error'
import {
  isUnknownSaveOutcome,
  queueTaskSave,
  taskSaveQueue,
  TaskSaveTimeoutError,
  withSaveDeadline,
} from '../lib/task-save-queue'

afterEach(() => {
  vi.useRealTimers()
  taskSaveQueue.current = Promise.resolve()
})

describe('task save queue', () => {
  it('runs saves one at a time, in the order queued', async () => {
    const order: string[] = []
    let finishFirst!: () => void
    const first = queueTaskSave(
      () =>
        new Promise<string>((resolve) => {
          order.push('first:start')
          finishFirst = () => {
            order.push('first:end')
            resolve('a')
          }
        })
    )
    const second = queueTaskSave(async () => {
      order.push('second')
      return 'b'
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(order).toEqual(['first:start'])
    finishFirst()
    await expect(first).resolves.toBe('a')
    await expect(second).resolves.toBe('b')
    expect(order).toEqual(['first:start', 'first:end', 'second'])
  })

  it('moves on after a failed save', async () => {
    const failed = queueTaskSave(async () => {
      throw new Error('nope')
    })
    const next = queueTaskSave(async () => 'ok')
    await expect(failed).rejects.toThrow('nope')
    await expect(next).resolves.toBe('ok')
  })

  it('times out a save that never settles, aborts it and lets later saves and reads continue', async () => {
    vi.useFakeTimers()
    let seen: AbortSignal | null = null
    const stuck = queueTaskSave((signal) => {
      seen = signal
      return new Promise(() => {})
    })
    const later = queueTaskSave(async () => 'later')
    const read = taskSaveQueue.current
    const stuckResult = stuck.catch((err) => err)
    await vi.advanceTimersByTimeAsync(20_000)
    const err = await stuckResult
    expect(err).toBeInstanceOf(TaskSaveTimeoutError)
    expect(seen!.aborted).toBe(true)
    expect(apiErrorMessage(err, 'fallback')).toMatch(/took too long/)
    await expect(later).resolves.toBe('later')
    await expect(read).resolves.toBeUndefined()
  })

  it('withSaveDeadline clears its timer when the save settles in time', async () => {
    vi.useFakeTimers()
    await expect(withSaveDeadline(async () => 1, 50)).resolves.toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a save that throws synchronously still moves the queue on and clears its deadline', async () => {
    vi.useFakeTimers()
    const failed = queueTaskSave(() => {
      throw new Error('sync')
    })
    await expect(failed).rejects.toThrow('sync')
    expect(vi.getTimerCount()).toBe(0)
    await expect(queueTaskSave(async () => 'next')).resolves.toBe('next')
  })

  it('only a client timeout leaves the outcome unknown', () => {
    expect(isUnknownSaveOutcome(new TaskSaveTimeoutError())).toBe(true)
    expect(isUnknownSaveOutcome(new Error('400'))).toBe(false)
  })
})

describe('server clock', async () => {
  const { noteServerClock, serverClock, taskSaveHeaders } = await import('../lib/task-save-queue')
  it('sends the deadline in server time once the server clock is known, fixed for the whole job', () => {
    serverClock.offset = null
    expect(taskSaveHeaders({ deadlineAt: 21_000 }, 1_000)).toEqual({ 'x-veerify-save-timeout': '20000' })
    noteServerClock({ response: { headers: new Headers({ date: new Date(Date.now() + 5_000).toUTCString() }) } })
    expect(Math.abs((serverClock.offset ?? 0) - 5_000)).toBeLessThan(1_500)
    serverClock.offset = 5_000
    // Later in the same job (after a read, say): same deadline, less time left.
    expect(taskSaveHeaders({ deadlineAt: 21_000 }, 11_000)).toEqual({
      'x-veerify-save-timeout': '10000',
      'x-veerify-save-deadline': String(21_000 + 5_000),
    })
    serverClock.offset = null
  })
})
