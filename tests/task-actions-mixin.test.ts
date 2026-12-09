import { afterEach, describe, expect, it, vi } from 'vitest'

const toast = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() })
vi.mock('vue-sonner', () => ({ toast }))

const { default: taskActionsMixin } = await import('~/lib/task-actions-mixin')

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

  it('a chunk with no usable answer is not rolled back and its tasks are read back', async () => {
    const tasks = Array.from({ length: 101 }, (_, n) => task(String(n)))
    const fetch = firstChunkCommits()
      .mockRejectedValueOnce(new Error('network down'))
      // Reading the uncertain task back: it was deleted after all.
      .mockRejectedValueOnce(Object.assign(new Error('Not found'), { statusCode: 404 }))
    vi.stubGlobal('$fetch', fetch)
    const self = host(tasks)
    await self.runTaskBulk('delete', tasks)
    await vi.waitFor(() => expect(self.uncertainTasks).toEqual({}))
    expect(fetch).toHaveBeenLastCalledWith('/api/tasks/projects/p1/100')
    expect(self.shown).toEqual([])
    expect(self.pendingTaskIds).toEqual([])
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Could not confirm the change to VEER-100'))
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining('not changed'))
  })

  it('an uncertain task takes no new action until its saved state is read back', async () => {
    const one = task('a', { status: 'in_progress' })
    let readBack: (value: unknown) => void = () => {}
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockImplementationOnce(() => new Promise((resolve) => (readBack = resolve)))
    vi.stubGlobal('$fetch', fetch)
    const self = host([one])
    await self.runTaskBulk('update', [one], { status: 'done' })
    // Shown as Done (maybe saved), but not writable: a second tick sends nothing.
    expect(self.shown[0].status).toBe('done')
    await self.runTaskBulk('update', [self.shown[0]], { status: 'todo' })
    expect(fetch).toHaveBeenCalledTimes(2)
    // The server never got it: the saved task comes back In progress, and it is free again.
    readBack({ data: { ...one, status: 'in_progress' } })
    await vi.waitFor(() => expect(self.pendingTaskIds).toEqual([]))
    expect(self.shown[0].status).toBe('in_progress')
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
