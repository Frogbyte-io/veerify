import { afterEach, describe, expect, it, vi } from 'vitest'
import FeedbackSettingsGithubApp from '~/components/feedback/settings/FeedbackSettingsGithubApp.vue'
import { toast } from 'vue-sonner'

vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const connect = FeedbackSettingsGithubApp.methods?.connect as (repo: unknown) => Promise<void>
const problemFor = FeedbackSettingsGithubApp.methods?.problemFor as (connection: { problem: string | null }) => unknown

describe('Feedback settings → GitHub app (07C2)', () => {
  afterEach(() => vi.unstubAllGlobals())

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
    let resolveFetch: (value: { data: { mode: string } }) => void = () => {}
    vi.stubGlobal(
      '$fetch',
      vi.fn(() => new Promise((resolve) => (resolveFetch = resolve)))
    )
    const pending = refresh.call(instance, 'conn')
    // The admin changes the mode and auto-create while the GET is pending.
    instance.form = { ...instance.form, mode: 'task_and_issue', autoCreate: true }
    resolveFetch({ data: { mode: 'off' } })
    await pending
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
