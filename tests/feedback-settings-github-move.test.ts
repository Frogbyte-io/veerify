import { afterEach, describe, expect, it, vi } from 'vitest'
import FeedbackSettingsGithub from '~/components/feedback/settings/FeedbackSettingsGithub.vue'
import FeedbackSettingsGithubApp from '~/components/feedback/settings/FeedbackSettingsGithubApp.vue'

vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const migrate = FeedbackSettingsGithub.methods?.migrate as () => Promise<void>
const problemFor = FeedbackSettingsGithubApp.methods?.problemFor as (connection: { problem: string | null }) => unknown

describe('Feedback settings → GitHub (07C2)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a finished move reloads the app section, which the move may have switched to "GitHub issue only"', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => ({ data: { status: 'migrated', linked: 1, missing: 0 } }))
    )
    const load = vi.fn()
    const refreshIntegration = vi.fn()
    const instance = { project: { slug: 'web' }, $refs: { app: { load } }, refreshIntegration, migration: null }
    await migrate.call(instance)
    expect(refreshIntegration).toHaveBeenCalled()
    expect(load).toHaveBeenCalled()
  })

  it('a move that did not finish leaves the app section alone', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => ({ data: { status: 'not_migrated', reason: 'repo_not_reachable' } }))
    )
    const load = vi.fn()
    await migrate.call({ project: { slug: 'web' }, $refs: { app: { load } }, migration: null })
    expect(load).not.toHaveBeenCalled()
  })

  it('a one-way repository stays disabled in "GitHub issue only" mode', () => {
    const issueOnly = { form: { mode: 'issue_only' } }
    expect(problemFor.call(issueOnly, { problem: 'one_way' })).toBe('syncs one-way')
    expect(problemFor.call(issueOnly, { problem: 'not_shared' })).toBeNull()
  })
})
