import { afterEach, describe, expect, it, vi } from 'vitest'
import FeedbackPage from '~/pages/feedback/index.vue'

const methods = FeedbackPage.methods as Record<string, (...args: unknown[]) => unknown>
const computed = FeedbackPage.computed as Record<string, () => unknown>

describe('Feedback list → GitHub column', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('deleting a post reloads the GitHub settings, so the column can hide', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => ({}))
    )
    const instance = {
      feedbackToDelete: { id: 'post' },
      showDeleteDialog: true,
      isDeleting: false,
      loadFeedback: vi.fn(async () => {}),
      loadGithubApp: vi.fn(async () => {}),
    }
    await methods.deleteFeedback!.call(instance)
    expect(instance.loadFeedback).toHaveBeenCalledOnce()
    expect(instance.loadGithubApp).toHaveBeenCalledOnce()
    expect(instance.showDeleteDialog).toBe(false)
  })

  it('a late answer for the project shown before never sets the column of the one shown now (#240)', async () => {
    const answers: Record<string, (value: unknown) => void> = {}
    vi.stubGlobal(
      '$fetch',
      vi.fn((url: string) => new Promise((resolve) => (answers[url] = resolve)))
    )
    const instance = {
      isAll: false,
      project: { id: 'a', slug: 'a' },
      githubAppRequestId: 0,
      githubApp: null as unknown,
    }
    const late = methods.loadGithubApp!.call(instance)
    instance.project = { id: 'b', slug: 'b' }
    const latest = methods.loadGithubApp!.call(instance)
    answers['/api/projects/b/feedback-github']!({ data: { mode: 'off' } })
    await latest
    answers['/api/projects/a/feedback-github']!({ data: { mode: 'issue_only' } })
    await late
    expect(instance.githubApp).toEqual({ mode: 'off' })
  })

  it('an answer that arrives after the switch but before the new load is dropped too', async () => {
    let answer: (value: unknown) => void = () => {}
    vi.stubGlobal(
      '$fetch',
      vi.fn(() => new Promise((resolve) => (answer = resolve)))
    )
    const instance = {
      isAll: false,
      project: { id: 'a', slug: 'a' },
      githubAppRequestId: 0,
      githubApp: null as unknown,
    }
    const late = methods.loadGithubApp!.call(instance)
    instance.project = { id: 'b', slug: 'b' }
    answer({ data: { mode: 'issue_only' } })
    await late
    expect(instance.githubApp).toBeNull()
  })

  it('a project that no longer files keeps the column only while it has issues', () => {
    const show = (hasIssues: boolean) =>
      computed.showGithubIssueColumn!.call({
        isAll: false,
        project: { id: 'p' },
        feedbackItems: [],
        githubApp: { appConfigured: true, mode: 'off', connection: null, hasIssues },
        githubAppFor: methods.githubAppFor,
      })
    expect(show(true)).toBe(true)
    expect(show(false)).toBe(false)
  })
})
