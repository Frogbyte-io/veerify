import { describe, expect, it, vi } from 'vitest'
import type { ActiveProjectContext } from '~/lib/active-project'
import { searchableQuery, searchRecords, searchScope, type SearchFetch } from '~/lib/command-search'

const project = (id: string, modules: Record<string, boolean>) => ({
  id,
  name: `Project ${id}`,
  slug: id,
  isPublic: false,
  role: 'member' as const,
  organizationId: 'org',
  identity: {} as never,
  modules: modules as never,
  productCount: 1,
})

const context = (scope: 'project' | 'all'): ActiveProjectContext => ({
  scope,
  project: { id: 'a', slug: 'a', name: 'Project a' },
  projects: [
    project('a', { feedbackEnabled: true, supportEnabled: true, tasksEnabled: true }),
    project('b', { feedbackEnabled: false, supportEnabled: true }),
  ],
})

function fakeFetch(answers: Record<string, unknown | Error>) {
  return vi.fn<SearchFetch>(async (url) => {
    const answer = answers[url]
    if (answer instanceof Error) throw answer
    return answer ?? { data: {} }
  })
}

describe('command palette record search', () => {
  it('searches from two characters, trimmed', () => {
    expect(searchableQuery(' a ')).toBeNull()
    expect(searchableQuery(' ab ')).toBe('ab')
  })

  it('in one project searches only that project; in All projects, every project with the tool on', () => {
    const one = searchScope(context('project'), true)
    expect(one.activeProjectId).toBe('a')
    expect(one.feedbackProjects.map((p) => p.id)).toEqual(['a'])
    expect(one.inboxProjects.map((p) => p.id)).toEqual(['a'])
    // Tasks off in the active project: only personal tasks are searched (the project would be refused).
    const off = context('project')
    off.projects![0]!.modules = { feedbackEnabled: true } as never
    expect(searchScope(off, true).tasksProject).toBe('personal')
    expect(one.tasksProject).toBe('a')
    const all = searchScope(context('all'), true)
    expect(all.activeProjectId).toBeNull()
    expect(all.feedbackProjects.map((p) => p.id)).toEqual(['a'])
    expect(all.inboxProjects.map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('asks each list endpoint with its own search parameter and links each result to its page', async () => {
    const fetcher = fakeFetch({
      '/api/tasks/list': { data: { tasks: [{ id: 't1', key: 'VEER-31', title: 'Fix login', projectId: 'a' }] } },
      '/api/feedback': { data: { items: [{ id: 'f1', title: 'Login is slow', projectId: 'a' }] } },
      '/api/support/conversations/combined': {
        data: {
          conversations: [
            { id: 'c1', inboxId: 'i1', subject: 'Cannot log in', displayId: 12, inbox: { name: 'Support' } },
          ],
        },
      },
      '/api/support/contacts': { data: { contacts: [{ id: 'p1', name: 'Lena', email: 'lena@example.com' }] } },
    })
    const { results, failed } = await searchRecords(fetcher, 'login', searchScope(context('project'), true))
    expect(failed).toEqual([])
    expect(fetcher).toHaveBeenCalledWith('/api/tasks/list', {
      query: { q: 'login', status: 'any', limit: 5, project: 'a' },
    })
    expect(fetcher).toHaveBeenCalledWith('/api/feedback', {
      query: { projectIds: 'a', search: 'login', limit: 5, sortBy: 'updatedAt' },
    })
    expect(fetcher).toHaveBeenCalledWith('/api/support/conversations/combined', {
      query: { search: 'login', view: 'all', limit: 5 },
    })
    expect(fetcher).toHaveBeenCalledWith('/api/support/contacts', {
      query: { projectId: 'a', search: 'login', limit: 5 },
    })
    expect(results.map((item) => [item.kind, item.title, item.detail, item.to])).toEqual([
      ['tasks', 'Fix login', 'VEER-31 · Project a', '/tasks/VEER-31?project=a'],
      ['feedback', 'Login is slow', 'Project a', '/feedback/f1'],
      ['conversations', 'Cannot log in', '#12 · Support', '/inbox?inboxId=i1&conversationId=c1'],
      ['contacts', 'Lena', 'lena@example.com', '/inbox/contacts/p1'],
    ])
  })

  it('skips kinds the scope does not allow, and keeps the rest when one fails', async () => {
    const fetcher = fakeFetch({
      '/api/feedback': new Error('403'),
      '/api/support/conversations/combined': { data: { conversations: [] } },
      '/api/support/contacts': { data: { contacts: [] } },
    })
    const { results, failed } = await searchRecords(fetcher, 'login', searchScope(context('all'), false))
    expect(fetcher.mock.calls.map(([url]) => url)).not.toContain('/api/tasks/list')
    expect(failed).toEqual(['feedback'])
    expect(results).toEqual([])
  })
})
