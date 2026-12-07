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
