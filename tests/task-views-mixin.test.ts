import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn() } }))

const { default: taskViewsMixin } = await import('~/lib/task-views-mixin')

type Methods = Record<string, (...args: unknown[]) => Promise<unknown>>
const methods = taskViewsMixin.methods as unknown as Methods

function host() {
  return {
    ...taskViewsMixin.data(),
    taskViews: [{ id: 'old-workspace-view' }],
    taskViewsLoaded: true,
    taskViewTarget: () => ({ scope: 'mine' }),
  }
}

describe('loadTaskViews', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the tabs on a failed reload of the same tab set', async () => {
    vi.stubGlobal('$fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const self = host()
    await methods.loadTaskViews.call(self)
    expect(self.taskViews).toEqual([{ id: 'old-workspace-view' }])
  })

  it('clears the tabs of another workspace when their replacement fails to load', async () => {
    vi.stubGlobal('$fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const self = host()
    await methods.loadTaskViews.call(self, { quiet: true, replace: true })
    expect(self.taskViews).toEqual([])
    expect(self.taskViewsLoaded).toBe(false)
  })

  it('drops an answer that lands after the page unmounted', async () => {
    let answer: (value: unknown) => void = () => {}
    vi.stubGlobal(
      '$fetch',
      vi.fn(() => new Promise((resolve) => (answer = resolve)))
    )
    const self = host()
    const loading = methods.loadTaskViews.call(self)
    ;(taskViewsMixin as unknown as { beforeUnmount: () => void }).beforeUnmount.call(self)
    answer({ data: [{ id: 'late' }] })
    await loading
    expect(self.taskViews).toEqual([{ id: 'old-workspace-view' }])
  })
})
