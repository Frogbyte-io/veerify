import { afterEach, describe, expect, it, vi } from 'vitest'

const toast = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() })
vi.mock('vue-sonner', () => ({ toast }))

const { default: taskActionsMixin, UNCERTAIN_SETTLE_MS } = await import('~/lib/task-actions-mixin')

type Task = {
  id: string
  key: string
  projectId: string | null
  status: string
  priority: string
  position: number
  dueDate: null
}
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  key: `VEER-${id}`,
  projectId: 'p1',
  status: 'todo',
  priority: 'none',
  position: 1024,
  dueDate: null,
  ...over,
})

/** A host list with the mixin's data and methods, recording what it shows. */
function host(shown: Task[]) {
  const self: Record<string, any> = {
    ...(taskActionsMixin.data as () => Record<string, unknown>)(),
    ...(taskActionsMixin.methods as Record<string, unknown>),
    shown: [...shown],
    taskActionsList() {
      return self.shown
    },
    taskActionsReplace(changed: Task[]) {
      const byId = new Map(changed.map((item) => [item.id, item]))
      self.shown = self.shown.map((item: Task) => byId.get(item.id) || item)
    },
    taskActionsRemove(ids: string[]) {
      self.shown = self.shown.filter((item: Task) => !ids.includes(item.id))
    },
    taskActionsInsert(items: Task[]) {
      self.shown = [...self.shown, ...items.filter((item) => !self.shown.some((row: Task) => row.id === item.id))]
    },
    taskActionsRefresh: vi.fn(),
  }
  return self
}

describe('task actions mixin', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    toast.mockClear()
    toast.error.mockClear()
  })

  const firstChunkCommits = () =>
    vi.fn().mockImplementationOnce(async (_url: string, options: { body: { items: { taskId: string }[] } }) => ({
      data: {
        results: options.body.items.map((item) => ({ ...item, ok: true, task: null, updatedAt: 'stamp' })),
      },
    }))

  it('a refused second chunk keeps the first chunk committed, with Undo for it, and rolls back the rest', async () => {
    const tasks = Array.from({ length: 101 }, (_, n) => task(String(n)))
    const fetch = firstChunkCommits().mockRejectedValueOnce(
      Object.assign(new Error('Bad'), { statusCode: 400, data: { error: { message: 'Bad request' } } })
    )
    vi.stubGlobal('$fetch', fetch)
    const self = host(tasks)
    await self.runTaskBulk('delete', tasks)
    expect(fetch).toHaveBeenCalledTimes(2)
    // The 100 deleted stay gone; the one in the refused request comes back.
    expect(self.shown.map((item: Task) => item.id)).toEqual(['100'])
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('1 task was not changed'))
    expect(toast).toHaveBeenCalledWith('100 tasks deleted', expect.objectContaining({ action: expect.anything() }))
  })

  describe('uncertain writes (no usable answer)', () => {
    afterEach(() => vi.useRealTimers())

    const saved = (over: Partial<Task> & { updatedAt: string }) => ({ data: { ...task('a'), ...over } })

    it('a deleted task is settled as gone only after two agreeing reads, then released', async () => {
      vi.useFakeTimers()
      const tasks = Array.from({ length: 101 }, (_, n) => task(String(n)))
      const notFound = Object.assign(new Error('Not found'), { statusCode: 404 })
      const fetch = firstChunkCommits().mockRejectedValueOnce(new Error('network down')).mockRejectedValue(notFound)
      vi.stubGlobal('$fetch', fetch)
      const self = host(tasks)
      await self.runTaskBulk('delete', tasks)
      expect(self.uncertainTasks['100']).toBeTruthy()
      expect(self.pendingTaskIds).toEqual(['100'])
      await vi.advanceTimersByTimeAsync(UNCERTAIN_SETTLE_MS)
      expect(self.uncertainTasks).toEqual({})
      expect(self.pendingTaskIds).toEqual([])
      expect(self.shown).toEqual([])
      expect(fetch).toHaveBeenLastCalledWith('/api/tasks/projects/p1/100')
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Could not confirm the change to VEER-100'))
      expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining('not changed'))
    })

    it('no new action starts while uncertain; a late write that lands between reads is waited for', async () => {
      vi.useFakeTimers()
      const one = task('a', { status: 'in_progress' })
      const fetch = vi
        .fn()
        .mockRejectedValueOnce(new Error('network down'))
        // First read: the write has not landed yet.
        .mockResolvedValueOnce(saved({ status: 'in_progress', updatedAt: 'u1' }))
        // It lands: Done, at a new version, twice.
        .mockResolvedValue(saved({ status: 'done', updatedAt: 'u2' }))
      vi.stubGlobal('$fetch', fetch)
      const self = host([one])
      await self.runTaskBulk('update', [one], { status: 'done' })
      await self.runTaskBulk('update', [self.shown[0]], { status: 'todo' })
      // Only the bulk write and the first read: the second tick sent nothing.
      expect(fetch.mock.calls.filter(([url]) => url === '/api/tasks/bulk')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(UNCERTAIN_SETTLE_MS)
      // The version changed between reads: still held.
      expect(self.pendingTaskIds).toEqual(['a'])
      await vi.advanceTimersByTimeAsync(UNCERTAIN_SETTLE_MS)
      expect(self.pendingTaskIds).toEqual([])
      expect(self.shown[0].status).toBe('done')
    })

    it('a transient error (429) never removes the task; a live task an uncertain delete hid is re-read via the list', async () => {
      vi.useFakeTimers()
      const one = task('a')
      const busy = Object.assign(new Error('Too many'), { statusCode: 429 })
      const fetch = vi
        .fn()
        .mockRejectedValueOnce(new Error('network down'))
        .mockRejectedValueOnce(busy)
        .mockResolvedValue(saved({ updatedAt: 'u1' }))
      vi.stubGlobal('$fetch', fetch)
      const self = host([one])
      await self.runTaskBulk('delete', [one])
      expect(self.shown).toEqual([])
      expect(self.pendingTaskIds).toEqual(['a'])
      self.taskActionsRefresh.mockClear()
      await vi.advanceTimersByTimeAsync(UNCERTAIN_SETTLE_MS)
      await vi.advanceTimersByTimeAsync(UNCERTAIN_SETTLE_MS)
      // The delete never landed: free again, and whether it belongs in this (maybe filtered) list is the list's call.
      expect(self.pendingTaskIds).toEqual([])
      expect(self.shown).toEqual([])
      expect(self.taskActionsRefresh).toHaveBeenCalled()
    })

    it('a per-item server error or an item the answer leaves out is unknown, not refused', async () => {
      vi.useFakeTimers()
      const a = task('a')
      const b = task('b')
      const c = task('c')
      const fetch = vi
        .fn()
        .mockResolvedValueOnce({
          data: {
            results: [
              { projectId: 'p1', taskId: 'a', ok: true, task: { ...a, priority: 'high' }, updatedAt: 'ua' },
              {
                projectId: 'p1',
                taskId: 'b',
                ok: false,
                error: { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong' },
              },
            ],
          },
        })
        .mockImplementation(() => new Promise(() => {}))
      vi.stubGlobal('$fetch', fetch)
      const self = host([a, b, c])
      await self.runTaskBulk('update', [a, b, c], { priority: 'high' })
      // B (500) and C (left out) keep their new look and stay locked; A is confirmed and offers Undo.
      expect(self.shown.map((item: Task) => item.priority)).toEqual(['high', 'high', 'high'])
      expect(Object.keys(self.uncertainTasks).sort()).toEqual(['b', 'c'])
      expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining('not changed'))
      expect(toast).toHaveBeenCalledWith(
        'VEER-a: priority High',
        expect.objectContaining({ action: expect.anything() })
      )
    })

    it('a read-back of a list the page left does not block the next list', async () => {
      vi.useFakeTimers()
      let answer: (value: unknown) => void = () => {}
      const fetch = vi
        .fn()
        .mockRejectedValueOnce(new Error('network down'))
        .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
        .mockRejectedValueOnce(new Error('network down'))
        .mockResolvedValue(saved({ id: 'b', updatedAt: 'u1' }))
      vi.stubGlobal('$fetch', fetch)
      const self = host([task('a')])
      await self.runTaskBulk('update', [task('a')], { priority: 'high' })
      // The page moves to another project while A's read-back waits.
      self.resetTaskWrites()
      self.shown = [task('b')]
      await self.runTaskBulk('update', [task('b')], { priority: 'high' })
      answer(saved({ updatedAt: 'old' }))
      await vi.advanceTimersByTimeAsync(UNCERTAIN_SETTLE_MS * 2)
      expect(self.pendingTaskIds).toEqual([])
      expect(self.uncertainTasks).toEqual({})
    })
  })

  it('a cross-project board move with an empty answer or a 5xx stays locked until it is read back', async () => {
    vi.useFakeTimers()
    try {
      const failures = [
        async () => ({}),
        async () => Promise.reject(Object.assign(new Error('Bad'), { statusCode: 502 })),
      ]
      for (const failure of failures) {
        const one = task('a')
        // The move landed after all: the read-back finds it Done.
        const saved = { data: { ...one, status: 'done', updatedAt: 'u1' } }
        vi.stubGlobal('$fetch', vi.fn().mockImplementationOnce(failure).mockResolvedValue(saved))
        const self = host([one])
        await self.moveTaskAcross(one, 'done', { beforeId: null, afterId: null })
        expect(self.pendingTaskIds).toEqual(['a'])
        expect(self.shown[0].status).toBe('done')
        await vi.advanceTimersByTimeAsync(UNCERTAIN_SETTLE_MS)
        expect(self.pendingTaskIds).toEqual([])
        expect(self.uncertainTasks).toEqual({})
        expect(self.shown[0]).toMatchObject({ status: 'done', updatedAt: 'u1' })
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('a move to personal tasks or a project with no usable answer re-reads the list instead of the task', async () => {
    const one = task('a')
    vi.stubGlobal('$fetch', vi.fn().mockRejectedValueOnce(new Error('network down')))
    const self = host([one])
    self.actionsTask = one
    await self.taskActionTransfer('personal')
    // Not a per-task read-back (it may live in the other space now): the list is read again and the task is free.
    expect(self.uncertainTasks).toEqual({})
    expect(self.pendingTaskIds).toEqual([])
    expect(self.taskActionsRefresh).toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Could not confirm the move; showing the tasks as saved')
  })

  it('a refused cross-project board move goes back', async () => {
    vi.stubGlobal('$fetch', vi.fn().mockRejectedValueOnce(Object.assign(new Error('No'), { statusCode: 403 })))
    const one = task('a')
    const self = host([one])
    await self.moveTaskAcross(one, 'done', { beforeId: null, afterId: null })
    expect(self.shown[0].status).toBe('todo')
    expect(self.pendingTaskIds).toEqual([])
  })

  it('a refused restore removes only rows the Undo added, never one already shown', async () => {
    const live = task('a')
    const gone = task('b')
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => ({
        data: {
          results: ['a', 'b'].map((taskId) => ({
            projectId: 'p1',
            taskId,
            ok: false,
            error: { statusCode: 409, code: 'CONFLICT', message: 'The task changed since' },
          })),
        },
      }))
    )
    // Someone restored A meanwhile: it is listed again. B is still deleted.
    const self = host([live])
    await self.undoTaskChange(
      'delete',
      [live, gone],
      [
        { projectId: 'p1', taskId: 'a', expectUpdatedAt: 'x' },
        { projectId: 'p1', taskId: 'b', expectUpdatedAt: 'y' },
      ]
    )
    expect(self.shown.map((item: Task) => item.id)).toEqual(['a'])
    expect(toast.error).toHaveBeenCalledWith('2 tasks were changed since and left as is')
  })

  it('a task with a write in flight takes no second action', async () => {
    let answer: (value: unknown) => void = () => {}
    vi.stubGlobal(
      '$fetch',
      vi.fn(() => new Promise((resolve) => (answer = resolve)))
    )
    const one = task('a')
    const self = host([one])
    const first = self.runTaskBulk('update', [one], { status: 'done' })
    await self.runTaskBulk('update', [self.shown[0]], { status: 'todo' })
    expect(($fetch as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1)
    answer({
      data: { results: [{ projectId: 'p1', taskId: 'a', ok: true, task: { ...one, status: 'done' }, updatedAt: 's' }] },
    })
    await first
    expect(self.pendingTaskIds).toEqual([])
  })

  it('answers of writes from before a reset (another project) are dropped', async () => {
    let answer: (value: unknown) => void = () => {}
    vi.stubGlobal(
      '$fetch',
      vi.fn(() => new Promise((resolve) => (answer = resolve)))
    )
    const one = task('a')
    const self = host([one])
    const writing = self.runTaskBulk('update', [one], { status: 'done' })
    self.resetTaskWrites()
    self.shown = [task('other', { projectId: 'p2' })]
    answer({
      data: { results: [{ projectId: 'p1', taskId: 'a', ok: true, task: { ...one, status: 'done' }, updatedAt: 's' }] },
    })
    await writing
    expect(self.shown.map((item: Task) => item.id)).toEqual(['other'])
    expect(self.taskWritesInFlight).toBe(0)
  })
})
