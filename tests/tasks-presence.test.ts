import { beforeEach, describe, expect, it, vi } from 'vitest'

type Answer = { data: { tasks: unknown[]; projects: unknown[] } }

function deferred() {
  let resolve!: (value: Answer) => void
  const promise = new Promise<Answer>((r) => (resolve = r))
  return { promise, resolve }
}

const answer = (projects: number, tasks = 0): Answer => ({
  data: { projects: Array.from({ length: projects }, () => ({})), tasks: Array.from({ length: tasks }, () => ({})) },
})

describe('loadTasksPresence', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('shares a request in flight, then asks again once it has settled', async () => {
    const fetch = vi.fn(async () => answer(1))
    vi.stubGlobal('$fetch', fetch)
    const { loadTasksPresence, tasksPresence } = await import('~/lib/tasks-presence')
    await Promise.all([loadTasksPresence(), loadTasksPresence()])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(tasksPresence.anywhere).toBe(true)
    fetch.mockResolvedValueOnce(answer(0))
    await loadTasksPresence()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(tasksPresence.anywhere).toBe(false)
  })

  it('counts personal tasks too, and keeps the last answer on errors', async () => {
    const fetch = vi.fn(async () => answer(0, 1))
    vi.stubGlobal('$fetch', fetch)
    const { loadTasksPresence, tasksPresence } = await import('~/lib/tasks-presence')
    await loadTasksPresence()
    expect(tasksPresence.anywhere).toBe(true)
    fetch.mockRejectedValueOnce(new Error('offline'))
    await loadTasksPresence()
    expect(tasksPresence.anywhere).toBe(true)
  })

  it('a forced reload wins over an older answer that arrives later', async () => {
    const first = deferred()
    const second = deferred()
    const fetch = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    vi.stubGlobal('$fetch', fetch)
    const { loadTasksPresence, tasksPresence } = await import('~/lib/tasks-presence')
    const older = loadTasksPresence()
    const newer = loadTasksPresence({ force: true })
    second.resolve(answer(1))
    await newer
    first.resolve(answer(0))
    await older
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(tasksPresence.anywhere).toBe(true)
  })

  it('a first personal task shows the entries, and an older answer still in flight does not hide them', async () => {
    const late = deferred()
    const fetch = vi.fn(() => late.promise)
    vi.stubGlobal('$fetch', fetch)
    const { loadTasksPresence, markTasksPresent, tasksPresence } = await import('~/lib/tasks-presence')
    const first = loadTasksPresence()
    markTasksPresent()
    expect(tasksPresence.anywhere).toBe(true)
    late.resolve(answer(0))
    await first
    expect(tasksPresence.anywhere).toBe(true)
  })
})
