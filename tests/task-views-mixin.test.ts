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
