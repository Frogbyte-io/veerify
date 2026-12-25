import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FeedbackDetailPage from '~/pages/feedback/[id]/index.vue'

const methods = FeedbackDetailPage.methods as Record<string, (...args: unknown[]) => unknown>
const ISSUE = { issueNumber: 7, issueUrl: 'https://github.invalid/a/b/issues/7', issueState: 'open' }
const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, second)).toISOString()

/** The detail page's GitHub check against a status save that overlaps it (#237). */
describe('Feedback detail → status and the GitHub check', () => {
  type Answer = { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  let gets: Answer[]
  let patches: Answer[]
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    gets = []
    patches = []
    vi.stubGlobal('alert', vi.fn())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal(
      '$fetch',
      vi.fn(
        (_url: string, options?: { method?: string }) =>
          new Promise((resolve, reject) => (options?.method === 'PATCH' ? patches : gets).push({ resolve, reject }))
      )
    )
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function page() {
    const instance: Record<string, any> = {
      pageActive: true,
      feedbackId: 'post',
      canManageFeedback: true,
      isUpdatingStatus: false,
      itemLoadGeneration: 0,
      statusSaveGeneration: 0,
      statusCheckMissed: false,
      item: { id: 'post', status: 'open', updatedAt: at(0), githubIssue: null, githubPending: { error: null } },
    }
    instance.loadStatusHistory = vi.fn(async () => {})
    for (const name of ['refreshGithubState', 'updateStatus']) instance[name] = methods[name]!.bind(instance)
    return instance
  }
  const linked = (status: string, second: number) => ({
    data: { id: 'post', status, updatedAt: at(second), githubIssue: ISSUE, githubPending: null },
  })

  it('takes the status that came with the issue', async () => {
    const instance = page()
    const check = instance.refreshGithubState()
    gets[0]!.resolve(linked('in_progress', 5))
    await check
    expect(instance.item).toMatchObject({ status: 'in_progress', githubIssue: ISSUE, githubPending: null })
    expect(gets).toHaveLength(1)
  })

  it('a check from before a save that answers after it does not undo the save', async () => {
    const instance = page()
    const check = instance.refreshGithubState()
    const save = instance.updateStatus('planned')
    // The save's time is earlier than the worker's, although it was written last.
    patches[0]!.resolve({ data: { status: 'planned', updatedAt: at(4) } })
    await save
    gets[0]!.resolve(linked('in_progress', 5))
    await flush()
    expect(instance.item).toMatchObject({ status: 'planned', githubIssue: ISSUE })
    // It asks once more and gets what is saved.
    expect(gets).toHaveLength(2)
    gets[1]!.resolve(linked('planned', 4))
    await check
    expect(instance.item.status).toBe('planned')
    expect(gets).toHaveLength(2)
  })

  it('shows the new status before the save answers and puts the old one back when it fails (#21)', async () => {
    const instance = page()
    const save = instance.updateStatus('planned')
    expect(instance.item.status).toBe('planned')
    patches[0]!.reject(new Error('offline'))
    await save
    expect(instance.item.status).toBe('open')
    expect(instance.loadStatusHistory).not.toHaveBeenCalled()
    const retry = instance.updateStatus('planned')
    patches[1]!.resolve({ data: { status: 'planned', updatedAt: at(4) } })
    await retry
    expect(instance.item).toMatchObject({ status: 'planned', updatedAt: at(4) })
    expect(instance.loadStatusHistory).toHaveBeenCalledOnce()
  })

  it('a failed save does not undo what a full load brought meanwhile', async () => {
    const instance = page()
    const save = instance.updateStatus('planned')
    instance.itemLoadGeneration++
    instance.item = { ...instance.item, status: 'completed' }
    patches[0]!.reject(new Error('offline'))
    await save
    expect(instance.item.status).toBe('completed')
  })

  it('a save that fails after the last check still ends on the status the issue brought', async () => {
    const instance = page()
    const save = instance.updateStatus('planned')
    const check = instance.refreshGithubState()
    gets[0]!.resolve(linked('in_progress', 5))
    await check
    // Still the status being saved (shown at once, #21), not the one the issue brought
    expect(instance.item).toMatchObject({ status: 'planned', githubIssue: ISSUE })
    patches[0]!.reject(new Error('offline'))
    await save
    expect(gets).toHaveLength(2)
    gets[1]!.resolve(linked('in_progress', 5))
    await flush()
    expect(instance.item.status).toBe('in_progress')
  })
})
