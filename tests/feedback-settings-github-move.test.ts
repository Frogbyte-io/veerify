import { afterEach, describe, expect, it, vi } from 'vitest'
import FeedbackSettingsGithub from '~/components/feedback/settings/FeedbackSettingsGithub.vue'
import FeedbackSettingsGithubApp from '~/components/feedback/settings/FeedbackSettingsGithubApp.vue'
import { toast } from 'vue-sonner'

vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const migrate = FeedbackSettingsGithub.methods?.migrate as () => Promise<void>
const connect = FeedbackSettingsGithubApp.methods?.connect as (repo: unknown) => Promise<void>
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
    const instance = {
      project: { slug: 'web' },
      $refs: { app: { load } },
      refreshIntegration,
      migration: null,
      migrationText: 'Moved: 1 linked issues, 2 links not moved.',
    }
    await migrate.call(instance)
    expect(refreshIntegration).toHaveBeenCalled()
    expect(load).toHaveBeenCalled()
    // The old section goes after the move: the links not moved are told in the toast.
    expect(toast.success).toHaveBeenCalledWith('Moved to the GitHub app', {
      description: 'Moved: 1 linked issues, 2 links not moved.',
    })
  })

  it('the move note counts issues and links in words', () => {
    const text = (FeedbackSettingsGithub.computed as unknown as Record<string, () => string>).migrationText!
    expect(text.call({ migration: { status: 'migrated', linked: 1, missing: 0 } })).toBe('Moved: 1 linked issue.')
    expect(text.call({ migration: { status: 'migrated', linked: 3, missing: 2 } })).toBe(
      'Moved: 3 linked issues, 2 links not moved (issue gone, in another repository, a pull request or linked elsewhere).'
    )
    expect(text.call({ migration: { status: 'not_migrated', reason: 'no_installation' } })).toContain(
      'Workspace settings → GitHub'
    )
    expect(text.call({ migration: { status: 'not_migrated' } })).toBe('Not moved yet. Try again.')
  })

  it('the old integration offers the app only when this server has it', () => {
    const computed = FeedbackSettingsGithub.computed as unknown as Record<string, () => string>
    const appOff = { appView: { appConfigured: false } }
    expect(computed.legacyDescription!.call(appOff)).not.toContain('GitHub app')
    expect(computed.setupText!.call(appOff)).toBe(
      'Moving needs the GitHub app, which is not set up on this server yet.'
    )
    const appOn = { appView: { appConfigured: true } }
    expect(computed.legacyDescription!.call(appOn)).toContain('move this project to it')
    expect(computed.setupText!.call(appOn)).toContain('Workspace settings → GitHub')
    // Not known yet (loading, or the app section failed): no pointer either way.
    expect(computed.legacyDescription!.call({ appView: null })).not.toContain('GitHub app')
  })

  it('an app section that fails to reload drops its earlier guidance', () => {
    const onAppFailed = FeedbackSettingsGithub.methods?.onAppFailed as () => void
    const instance = { appView: { appConfigured: true } as unknown, appFailed: false }
    onAppFailed.call(instance)
    expect(instance).toEqual({ appView: null, appFailed: true })
    const computed = FeedbackSettingsGithub.computed as unknown as Record<string, () => string>
    expect(computed.legacyDescription!.call(instance)).not.toContain('GitHub app')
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

  it('edits made while the list reloads after a connect are kept', async () => {
    const refresh = FeedbackSettingsGithubApp.methods?.refreshAfterConnect as (id: string) => Promise<void>
    const instance: { form: Record<string, unknown>; view: unknown } = {
      form: { mode: 'issue_only', connectionId: '', autoCreate: false },
      view: null,
    }
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => {
        // The admin changes the mode and auto-create while the GET is pending.
        instance.form = { ...instance.form, mode: 'task_and_issue', autoCreate: true }
        return { data: { mode: 'off' } }
      })
    )
    await refresh.call(instance, 'conn')
    expect(instance.form).toEqual({ mode: 'task_and_issue', connectionId: 'conn', autoCreate: true })
    expect(instance.view).toEqual({ mode: 'off' })
  })

  it('a connected repository is reported connected even when the list cannot be read again', async () => {
    vi.mocked(toast.error).mockClear()
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (_url: string, init?: { method?: string }) => {
        if (init?.method === 'POST') return { data: { id: 'conn' } }
        throw new Error('offline')
      })
    )
    const instance = {
      api: '/api/projects/web/feedback-github',
      form: { mode: 'issue_only', connectionId: '', autoCreate: false },
      pickerOpen: true,
      sharing: null,
      connecting: null,
      refreshAfterConnect: FeedbackSettingsGithubApp.methods?.refreshAfterConnect,
    }
    await connect.call(instance, { repoId: 1, fullName: 'acme/web', visibility: 'public' })
    expect(toast.success).toHaveBeenCalledWith('Connected acme/web')
    expect(toast.error).toHaveBeenCalledWith('Connected, but the list could not be refreshed. Reload the page.')
    expect(instance.pickerOpen).toBe(false)
    expect(instance.connecting).toBeNull()
  })
})
