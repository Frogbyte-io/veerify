import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn() } }))

const { default: taskViewsMixin } = await import('~/lib/task-views-mixin')

type Methods = Record<string, (...args: unknown[]) => unknown>
const methods = taskViewsMixin.methods as unknown as Methods

function host(view = '') {
  const replaced: unknown[] = []
  const self: Record<string, unknown> = {
    ...taskViewsMixin.data(),
    taskViews: [{ id: 'old-view' }],
    taskViewsLoaded: true,
    $route: { query: view ? { view } : {} },
    $router: { replace: (to: unknown) => replaced.push(to) },
    replaced,
  }
  self.activeViewKey = view || 'my'
  self.activeTaskView = null
  for (const [name, fn] of Object.entries(methods)) self[name] = fn.bind(self)
  return self
}

describe('loadTaskViews', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the views on a failed reload', async () => {
    vi.stubGlobal('$fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const self = host()
    await methods.loadTaskViews.call(self)
    expect(self.taskViews).toEqual([{ id: 'old-view' }])
  })

  it('loads the built-in and saved views together', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string) => ({ data: url.endsWith('/builtin') ? [{ key: 'my' }] : [{ id: 'v1' }] }))
    )
    const self = host()
    await methods.loadTaskViews.call(self)
    expect(self.builtinViews).toEqual([{ key: 'my' }])
    expect(self.taskViews).toEqual([{ id: 'v1' }])
  })

  it('applies each answer on its own when the other endpoint fails', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/builtin')) throw new Error('down')
        return { data: [{ id: 'v1' }] }
      })
    )
    const self = host()
    self.builtinViews = [{ key: 'my', name: 'Mine' }]
    await methods.loadTaskViews.call(self)
    expect(self.builtinViews).toEqual([{ key: 'my', name: 'Mine' }])
    expect(self.taskViews).toEqual([{ id: 'v1' }])

    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/builtin')) return { data: [{ key: 'all' }] }
        throw new Error('down')
      })
    )
    await methods.loadTaskViews.call(self)
    expect(self.builtinViews).toEqual([{ key: 'all' }])
    expect(self.taskViews).toEqual([{ id: 'v1' }])
  })

  it('applies the saved views while the built-in ones are still loading, and waits only for them when asked', async () => {
    let finishBuiltin!: (value: unknown) => void
    vi.stubGlobal(
      '$fetch',
      vi.fn((url: string) =>
        url.endsWith('/builtin')
          ? new Promise((resolve) => (finishBuiltin = resolve))
          : Promise.resolve({ data: [{ id: 'v2' }] })
      )
    )
    const self = host()
    await methods.loadTaskViews.call(self, { wait: 'saved' })
    expect(self.taskViews).toEqual([{ id: 'v2' }])
    expect(self.taskViewsLoading).toBe(true)
    finishBuiltin({ data: [{ key: 'my' }] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(self.builtinViews).toEqual([{ key: 'my' }])
    expect(self.taskViewsLoading).toBe(false)
  })

  it('forgets the old workspace views on a failed reload after a workspace switch', async () => {
    vi.stubGlobal('$fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const self = host()
    await methods.loadTaskViews.call(self, { quiet: true, reset: true })
    expect(self.taskViews).toEqual([])
    expect(self.builtinViews).toEqual([])
    expect(self.taskViewsLoaded).toBe(false)
  })

  it('drops an answer that lands after the page unmounted', async () => {
    const answers: ((value: unknown) => void)[] = []
    vi.stubGlobal(
      '$fetch',
      vi.fn(() => new Promise((resolve) => answers.push(resolve)))
    )
    const self = host()
    const loading = methods.loadTaskViews.call(self)
    ;(taskViewsMixin as unknown as { beforeUnmount: () => void }).beforeUnmount.call(self)
    for (const answer of answers) answer({ data: [{ id: 'late' }] })
    await loading
    expect(self.taskViews).toEqual([{ id: 'old-view' }])
  })

  it('leaves a saved view the workspace does not have for My tasks; built-in keys always stay', () => {
    const unknown = host('gone')
    methods.dropUnknownView.call(unknown, true)
    expect(unknown.replaced).toEqual([{ query: {} }])
    const builtin = host('all')
    methods.dropUnknownView.call(builtin, true)
    expect(builtin.replaced).toEqual([])
  })
})
