import { afterEach, describe, expect, it, vi } from 'vitest'

const clearCache = vi.fn()
vi.mock('~/lib/dashboard-bootstrap-client', () => ({ clearDashboardBootstrapCache: () => clearCache() }))
vi.mock('~/lib/active-project', () => ({ loadActiveProject: vi.fn() }))

const { default: tasksPageMixin } = await import('~/lib/tasks-page-mixin')

type Methods = Record<string, (...args: unknown[]) => unknown>
const methods = tasksPageMixin.methods as unknown as Methods

function host(wantedOrganizationId: string) {
  const self: Record<string, unknown> = { wantedOrganizationId, ignoreProjectEvent: false }
  self.announceActiveChange = (detail: unknown) => methods.announceActiveChange.call(self, detail)
  return self
}

describe('switchToAllProjects', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    clearCache.mockClear()
  })

  it('announces a workspace switch even when All projects then fails', async () => {
    const dispatched: unknown[] = []
    vi.stubGlobal('window', { dispatchEvent: (event: CustomEvent) => dispatched.push([event.type, event.detail]) })
    vi.stubGlobal(
      'CustomEvent',
      class {
        constructor(
          public type: string,
          public init: { detail: unknown }
        ) {}
        get detail() {
          return this.init.detail
        }
      }
    )
    const failure = Object.assign(new Error('boom'), { statusCode: 500 })
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/projects/active') throw failure
        return {}
      })
    )
    const context = { organization: { id: 'org-a' }, scope: 'project' }
    await expect(methods.switchToAllProjects.call(host('org-b'), context)).rejects.toBe(failure)
    expect(clearCache).toHaveBeenCalledTimes(1)
    expect(dispatched).toEqual([['veerify:active-project-changed', { organizationId: 'org-b' }]])
  })

  it('announces nothing when the failing call did not switch the workspace', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    const failure = Object.assign(new Error('boom'), { statusCode: 500 })
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => {
        throw failure
      })
    )
    const context = { organization: { id: 'org-a' }, scope: 'project' }
    await expect(methods.switchToAllProjects.call(host(''), context)).rejects.toBe(failure)
    expect(clearCache).not.toHaveBeenCalled()
    expect(dispatchEvent).not.toHaveBeenCalled()
  })
})

describe('labels', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a label list read started before a picker create never drops the new label', async () => {
    const stale = { data: [{ id: 'a', name: 'A', color: '#000000', taskCount: 0 }] }
    const fresh = { data: [...stale.data, { id: 'b', name: 'B', color: '#ffffff', taskCount: 0 }] }
    let releaseStale!: (value: unknown) => void
    const responses = [new Promise((resolve) => (releaseStale = resolve)), Promise.resolve(fresh)]
    vi.stubGlobal(
      '$fetch',
      vi.fn(() => responses.shift())
    )
    const self: Record<string, any> = { project: { id: 'p1' }, isPersonal: false, labels: [], labelsRequest: 0 }
    self.tasksApi = (path = '') => `/api/tasks/projects/p1${path}`
    self.loadProjectList = (name: string) => methods.loadProjectList.call(self, name)
    self.loadLabels = () => methods.loadLabels.call(self)

    const before = self.loadLabels()
    methods.onLabelCreated.call(self, { id: 'b', name: 'B', color: '#ffffff' })
    expect(self.labels.map((l: { id: string }) => l.id)).toEqual(['b'])
    releaseStale(stale)
    await before
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(self.labels.map((l: { id: string }) => l.id)).toEqual(['a', 'b'])
  })
})

describe('scoped lists (lib/task-scoped-lists.ts)', () => {
  it('keeps a list loaded for its key, reads again on force, drops a stale or cancelled answer', async () => {
    const { loadScopedList, resetScopedLists, scopedListData } = await import('../lib/task-scoped-lists')
    const host: Record<string, any> = { ...scopedListData('epics') }
    let reads = 0
    const read = async () => [{ id: `e${++reads}` }]
    await loadScopedList(host, 'epics', { key: 'p1', read })
    await loadScopedList(host, 'epics', { key: 'p1', read })
    expect(reads).toBe(1)
    await loadScopedList(host, 'epics', { key: 'p1', read, force: true })
    expect(host.epics).toEqual([{ id: 'e2' }])

    let release!: (value: unknown[]) => void
    const pending = loadScopedList(host, 'epics', {
      key: 'p2',
      read: () => new Promise<unknown[]>((resolve) => (release = resolve)),
    })
    // Another workspace: the answer on its way is dropped.
    resetScopedLists(host, ['epics'], { cancel: true })
    release([{ id: 'stale' }])
    await pending
    expect(host.epics).toEqual([{ id: 'e2' }])
    expect(host.epicsFor).toBeNull()
    expect(host.epicsLoading).toBe(false)

    await loadScopedList(host, 'epics', {
      key: 'p3',
      read: async () => {
        throw new Error('boom')
      },
      errorMessage: () => 'Could not load epics',
    })
    expect(host.epicsError).toBe('Could not load epics')
    resetScopedLists(host, ['epics'], { clear: true })
    expect(host.epics).toEqual([])
  })
})
