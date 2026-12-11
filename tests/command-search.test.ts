import { describe, expect, it, vi } from 'vitest'
import type { ActiveProjectContext } from '~/lib/active-project'
import {
  CONTACT_PROJECTS_MAX,
  TASK_QUERY_MAX_LENGTH,
  searchableQuery,
  searchRecords,
  truncateQuery,
  searchScope,
  type SearchFetch,
} from '~/lib/command-search'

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
      '/api/support/conversations/combined': {
        data: { conversations: [{ id: 'c1', inboxId: 'i1', subject: 'Cannot log in', displayId: 12 }] },
      },
      '/api/support/contacts': { data: { contacts: [] } },
    })
    const { results, failed } = await searchRecords(fetcher, 'login', searchScope(context('all'), false))
    expect(fetcher.mock.calls.map(([url]) => url)).not.toContain('/api/tasks/list')
    expect(failed).toEqual(['feedback'])
    expect(results.map((item) => [item.kind, item.title])).toEqual([['conversations', 'Cannot log in']])
  })

  it('sends tasks at most the 100 characters their endpoint accepts', async () => {
    const fetcher = fakeFetch({})
    const query = searchableQuery('x'.repeat(150))!
    expect(query).toHaveLength(150)
    await searchRecords(fetcher, query, searchScope(context('project'), true))
    expect(fetcher).toHaveBeenCalledWith('/api/tasks/list', {
      query: { q: 'x'.repeat(TASK_QUERY_MAX_LENGTH), status: 'any', limit: 5, project: 'a' },
    })
    expect(fetcher).toHaveBeenCalledWith(
      '/api/feedback',
      expect.objectContaining({ query: expect.objectContaining({ search: query }) })
    )
  })

  it('never cuts a query inside an emoji, so the URL stays encodable', async () => {
    const emoji = '😀'
    expect(truncateQuery('x'.repeat(99) + emoji, 100)).toBe('x'.repeat(99))
    expect(truncateQuery('x'.repeat(98) + emoji, 100)).toBe('x'.repeat(98) + emoji)
    expect(truncateQuery('short', 100)).toBe('short')
    expect(searchableQuery('x'.repeat(199) + emoji)).toBe('x'.repeat(199))
    const fetcher = fakeFetch({})
    await searchRecords(fetcher, 'x'.repeat(99) + emoji + 'tail', searchScope(context('project'), true))
    const sent = fetcher.mock.calls.find(([url]) => url === '/api/tasks/list')![1].query.q as string
    expect(sent).toBe('x'.repeat(99))
    expect(() => encodeURIComponent(sent)).not.toThrow()
  })

  it('searches contacts in the first projects with Inbox only, and counts the ones skipped', async () => {
    const many = context('all')
    many.projects = ['a', 'b', 'c', 'd', 'e'].map((id) => project(id, { supportEnabled: true }))
    const fetcher = fakeFetch({})
    const { contactProjectsSkipped } = await searchRecords(fetcher, 'lena', searchScope(many, false))
    const contactCalls = fetcher.mock.calls.filter(([url]) => url === '/api/support/contacts')
    expect(contactCalls.map(([, options]) => options.query.projectId)).toEqual(['a', 'b', 'c'])
    expect(CONTACT_PROJECTS_MAX).toBe(3)
    expect(contactProjectsSkipped).toBe(2)
    const few = await searchRecords(fakeFetch({}), 'lena', searchScope(context('all'), false))
    expect(few.contactProjectsSkipped).toBe(0)
  })
})
