import { afterEach, describe, expect, it, vi } from 'vitest'
import FeedbackPage from '~/pages/feedback/index.vue'
import {
  DEFAULT_FEEDBACK_FILTERS,
  feedbackFiltersKey,
  feedbackFiltersQuery,
  publicBoardFiltersQuery,
  readFeedbackFilters,
  readPublicBoardFilters,
} from '~/lib/feedback-filters'

describe('Feedback filters in the address (#11)', () => {
  it('an address without filters is the default: newest first', () => {
    expect(readFeedbackFilters({})).toEqual(DEFAULT_FEEDBACK_FILTERS)
    expect(DEFAULT_FEEDBACK_FILTERS.sortBy).toBe('createdAt')
    expect(feedbackFiltersQuery({}, DEFAULT_FEEDBACK_FILTERS)).toEqual({})
  })

  it('reads back what it wrote and keeps other parameters', () => {
    const filters = {
      status: 'under_review',
      categoryId: 'cat-1',
      search: 'dark mode',
      sortBy: 'voteCount',
      sortOrder: 'asc',
    } as const
    const query = feedbackFiltersQuery({ product: 'decker', q: 'old' }, filters)
    expect(query).toEqual({
      product: 'decker',
      status: 'under_review',
      category: 'cat-1',
      q: 'dark mode',
      sort: 'votes',
      order: 'asc',
    })
    expect(readFeedbackFilters(query)).toEqual(filters)
    expect(feedbackFiltersQuery(query, DEFAULT_FEEDBACK_FILTERS)).toEqual({ product: 'decker' })
  })

  it('ignores unknown sorts and takes the first of repeated values', () => {
    expect(readFeedbackFilters({ sort: 'toString', order: 'up', status: ['open', 'closed'] })).toEqual({
      ...DEFAULT_FEEDBACK_FILTERS,
      status: 'open',
    })
  })

  it('the public board drops values it does not offer and stays on Most voted', () => {
    const offered = { statuses: ['open'], categoryIds: ['cat-1'], tags: ['question'] }
    const none = { status: '', categoryId: '', tag: '', sortBy: 'voteCount' }
    expect(readPublicBoardFilters({}, offered)).toEqual(none)
    expect(readPublicBoardFilters({ status: 'closed', category: 'gone', tag: 'x', sort: 'title' }, offered)).toEqual(
      none
    )
    const query = { status: 'open', category: 'cat-1', tag: 'question', sort: 'newest' }
    const filters = readPublicBoardFilters(query, offered)
    expect(filters).toEqual({ status: 'open', categoryId: 'cat-1', tag: 'question', sortBy: 'createdAt' })
    expect(publicBoardFiltersQuery({}, filters)).toEqual(query)
  })
})

describe('Feedback list filters', () => {
  afterEach(() => vi.unstubAllGlobals())

  function page(query: Record<string, unknown> = {}) {
    const instance: Record<string, any> = {
      ...FeedbackPage.methods,
      $route: { path: '/feedback', query },
      $router: { replace: vi.fn(async () => {}) },
      viewMode: 'kanban',
      isAll: false,
      project: { id: 'p', slug: 'p' },
      viewProjectIds: ['p'],
      scopeReady: true,
      pagination: { page: 3, limit: 20 },
      categories: [],
      filtersInUrl: '',
      loadFeedback: vi.fn(async () => {}),
    }
    Object.defineProperty(instance, 'urlFilters', {
      get: () => (FeedbackPage.computed as Record<string, () => unknown>).urlFilters!.call(instance),
    })
    return instance
  }

  it('a status or a sort opens the list; a category or a search keeps the board', () => {
    for (const query of [{ status: 'open' }, { sort: 'votes' }, { order: 'asc' }]) {
      const instance = page(query)
      instance.applyRouteFilters()
      expect(instance.viewMode).toBe('table')
    }
    const instance = page({ category: 'c', q: 'x' })
    instance.applyRouteFilters()
    expect(instance).toMatchObject({ viewMode: 'kanban', categoryFilter: 'c', searchQuery: 'x' })
  })

  it('a filter change goes to page 1, writes the address once and is not applied again from there', async () => {
    const instance = page({ product: 'decker' })
    instance.applyRouteFilters()
    instance.categoryFilter = 'c'
    await instance.reloadFiltered()
    expect(instance.pagination.page).toBe(1)
    expect(instance.$router.replace).toHaveBeenCalledExactlyOnceWith({ query: { product: 'decker', category: 'c' } })
    instance.$route.query = { product: 'decker', category: 'c' }
    instance.onRouteQueryChange()
    expect(instance.loadFeedback).toHaveBeenCalledOnce()
  })

  it('a link without filters clears them; another page’s address is left alone', () => {
    const instance = page({ category: 'c' })
    instance.applyRouteFilters()
    instance.$route = { path: '/feedback/123', query: {} }
    instance.onRouteQueryChange()
    expect(instance.categoryFilter).toBe('c')
    instance.$route = { path: '/feedback', query: {} }
    instance.onRouteQueryChange()
    expect(instance.categoryFilter).toBe('')
    expect(instance.loadFeedback).toHaveBeenCalledOnce()
  })

  it('a category the project does not have is dropped and the list loaded again', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => ({ data: [{ id: 'mine', name: 'Mine' }] }))
    )
    const instance = page({ category: 'gone' })
    instance.applyRouteFilters()
    await instance.loadCategories()
    expect(instance.categoryFilter).toBe('')
    expect(instance.loadFeedback).toHaveBeenCalledOnce()
    expect(feedbackFiltersKey(instance.urlFilters)).toBe(feedbackFiltersKey(DEFAULT_FEEDBACK_FILTERS))
  })
})
