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
