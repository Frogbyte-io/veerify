/**
 * Feedback list filters in the address (#11), so a filtered list can be shared, reloaded and reached with Back.
 * Used by the internal list (`/feedback`) and the public board. Defaults are left out of the address, unknown values
 * are ignored, and other parameters (`product`, `new`, …) are kept.
 */

type Query = Record<string, unknown>

const SORT_BY_PARAM = { newest: 'createdAt', votes: 'voteCount', updated: 'updatedAt', title: 'title' } as const

type SortParam = keyof typeof SORT_BY_PARAM
export type FeedbackSort = (typeof SORT_BY_PARAM)[SortParam]

export interface FeedbackFilters {
  status: string
  categoryId: string
  search: string
  sortBy: FeedbackSort
  sortOrder: 'asc' | 'desc'
}

export const DEFAULT_FEEDBACK_FILTERS: Readonly<FeedbackFilters> = {
  status: '',
  categoryId: '',
  search: '',
  sortBy: 'createdAt',
  sortOrder: 'desc',
}

export interface PublicBoardFilters {
  status: string
  categoryId: string
  tag: string
  sortBy: 'voteCount' | 'createdAt'
}

function text(value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value
  return typeof first === 'string' ? first.trim() : ''
}

function sortFromParam(value: unknown): FeedbackSort | null {
  const param = text(value)
  return Object.hasOwn(SORT_BY_PARAM, param) ? SORT_BY_PARAM[param as SortParam] : null
}

function sortToParam(sortBy: FeedbackSort): string {
  return Object.entries(SORT_BY_PARAM).find(([, column]) => column === sortBy)?.[0] ?? ''
}

/** `query` with `params` set; empty ones are removed. */
function withParams(query: Query, params: Record<string, string>): Query {
  const others = Object.entries(query).filter(([key]) => !Object.hasOwn(params, key))
  return Object.fromEntries([...others, ...Object.entries(params).filter(([, value]) => value)])
}

export function readFeedbackFilters(query: Query): FeedbackFilters {
  return {
    // The API refuses longer values
    status: text(query.status).slice(0, 100),
    categoryId: text(query.category),
    search: text(query.q),
    sortBy: sortFromParam(query.sort) ?? DEFAULT_FEEDBACK_FILTERS.sortBy,
    sortOrder: text(query.order) === 'asc' ? 'asc' : 'desc',
  }
}

export function feedbackFiltersQuery(query: Query, filters: FeedbackFilters): Query {
  return withParams(query, {
    status: filters.status,
    category: filters.categoryId,
    q: filters.search.trim(),
    sort: filters.sortBy === DEFAULT_FEEDBACK_FILTERS.sortBy ? '' : sortToParam(filters.sortBy),
    order: filters.sortOrder === 'asc' ? 'asc' : '',
  })
}

/** Two sets of filters that give the same address have the same key. */
export function feedbackFiltersKey(filters: FeedbackFilters): string {
  return JSON.stringify(feedbackFiltersQuery({}, filters))
}

/** The public board's filters; values the board does not offer are dropped (its API refuses them). */
export function readPublicBoardFilters(
  query: Query,
  offered: { statuses: string[]; categoryIds: string[]; tags: string[] }
): PublicBoardFilters {
  const pick = (value: unknown, options: string[]) => (options.includes(text(value)) ? text(value) : '')
  return {
    status: pick(query.status, offered.statuses),
    categoryId: pick(query.category, offered.categoryIds),
    tag: pick(query.tag, offered.tags),
    sortBy: sortFromParam(query.sort) === 'createdAt' ? 'createdAt' : 'voteCount',
  }
}

export function publicBoardFiltersQuery(query: Query, filters: PublicBoardFilters): Query {
  return withParams(query, {
    status: filters.status,
    category: filters.categoryId,
    tag: filters.tag,
    sort: filters.sortBy === 'voteCount' ? '' : sortToParam(filters.sortBy),
  })
}
