import { describe, expect, it, vi } from 'vitest'
import FeedbackPage from '~/pages/feedback/index.vue'

const methods = FeedbackPage.methods as Record<string, (...args: unknown[]) => unknown>

describe('Feedback list: an issue that may exist already (07C2)', () => {
  it('asks before sending again, and sends with the confirmation only after the person agreed', () => {
    const item = { id: 'post', title: 'Post' }
    const createGithubIssue = vi.fn()
    const page = { githubConfirmItem: null as unknown, createGithubIssue }
    const conflict = { data: { error: { code: 'GITHUB_ISSUE_MAY_EXIST', message: 'Check GitHub' } } }
    expect(methods.askGithubConfirm!.call(page, item, conflict)).toBe(true)
    expect(page.githubConfirmItem).toBe(item)
    expect(methods.askGithubConfirm!.call(page, item, { data: { error: { code: 'CONFLICT' } } })).toBe(false)
    methods.confirmGithubIssue!.call(page)
    expect(page.githubConfirmItem).toBeNull()
    expect(createGithubIssue).toHaveBeenCalledWith(item, true)
  })
})

describe('Feedback list: the background refresh while an issue is on its way', () => {
  it('reloads without the skeleton or an error state', async () => {
    const seen: boolean[] = []
    const page = {
      project: { id: 'p' },
      isAll: false,
      viewProjectIds: [],
      pagination: { page: 1, limit: 20 },
      productFilterId: null,
      searchQuery: '',
      viewMode: 'table',
      sortBy: 'createdAt',
      sortOrder: 'desc',
      statusFilter: '',
      feedbackRequestId: 0,
      isFeedbackLoading: false,
      feedbackError: null as string | null,
      kanbanNotice: 'kept',
      feedbackItems: [] as unknown[],
      buildKanbanData: vi.fn(),
      updateStatusCounts: vi.fn(),
    }
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => {
        seen.push(page.isFeedbackLoading)
        return { data: { items: [{ id: 'a' }], pagination: page.pagination } }
      })
    )
    await methods.loadFeedback!.call(page, { silent: true })
    expect(seen).toEqual([false])
    expect(page.kanbanNotice).toBe('kept')
    expect(page.feedbackItems).toHaveLength(1)
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => {
        throw new Error('offline')
      })
    )
    await methods.loadFeedback!.call(page, { silent: true })
    expect(page.feedbackError).toBeNull()
    expect(page.feedbackItems).toHaveLength(1)
    vi.unstubAllGlobals()
  })
})
