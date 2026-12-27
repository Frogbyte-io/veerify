/**
 * What the Inbox list shows, as one value: a view (`lib/support-views.ts`) plus filters. The page keeps it in the
 * address, and a saved view (#43) stores it under a name. Search is not part of it: it looks for one conversation.
 */

export const SUPPORT_VIEW_PRIORITIES = ['urgent', 'high', 'normal', 'low', 'none'] as const
export const SUPPORT_VIEW_NAME_MAX = 80
/** Saved views one person may keep in one inbox. */
export const SUPPORT_VIEWS_PER_OWNER = 50

export const SUPPORT_LIST_VIEWS = [
  'inbox',
  'assigned-to-me',
  'unassigned',
  'breaching-soon',
  'snoozed',
  'resolved',
  'archived',
  'spam',
  'trash',
  'all',
] as const
export type SupportListView = (typeof SUPPORT_LIST_VIEWS)[number]
export const DEFAULT_SUPPORT_VIEW: SupportListView = 'inbox'

/** Everything but `view` is absent when it does not filter. */
export interface SupportViewFilters {
  view: SupportListView
  addressId?: string
  tagId?: string
  /** `me` (whoever looks), `none` (unassigned) or a user id */
  assignee?: string
  /** `none`: no priority set */
  priority?: (typeof SUPPORT_VIEW_PRIORITIES)[number]
  /** Received in the last so many days */
  receivedDays?: number
  csat?: 'rated' | 'unrated'
}

export interface SupportSavedView {
  id: string
  inboxId: string
  name: string
  /** Everyone who can work in the inbox sees it */
  shared: boolean
  filters: SupportViewFilters
  isOwner: boolean
  /** Whether the caller may change or delete it; only its owner may stop sharing it */
  canEdit: boolean
  updatedAt: string
}

export const SUPPORT_RECEIVED_OPTIONS = [
  { value: 1, label: 'Last 24 hours' },
  { value: 7, label: 'Last 7 days' },
  { value: 30, label: 'Last 30 days' },
  { value: 90, label: 'Last 90 days' },
]

export const SUPPORT_VIEW_PRIORITY_LABELS: Record<(typeof SUPPORT_VIEW_PRIORITIES)[number], string> = {
  urgent: 'Urgent',
  high: 'High',
  normal: 'Normal',
  low: 'Low',
  none: 'No priority',
}

export function receivedLabel(days: number): string {
  return SUPPORT_RECEIVED_OPTIONS.find((option) => option.value === days)?.label ?? `Last ${days} days`
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

/** Known, valid fields only: for state, stored views and addresses alike. */
export function normalizeSupportFilters(raw: Record<string, unknown> | null | undefined): SupportViewFilters {
  const input = raw ?? {}
  const view = SUPPORT_LIST_VIEWS.find((item) => item === input.view) ?? DEFAULT_SUPPORT_VIEW
  const priority = SUPPORT_VIEW_PRIORITIES.find((item) => item === input.priority)
  const days = Number(input.receivedDays)
  const filters: SupportViewFilters = { view }
  const addressId = text(input.addressId)
  const tagId = text(input.tagId)
  const assignee = text(input.assignee)
  if (addressId) filters.addressId = addressId
  if (tagId) filters.tagId = tagId
  if (assignee) filters.assignee = assignee
  if (priority) filters.priority = priority
  if (Number.isInteger(days) && days >= 1 && days <= 365) filters.receivedDays = days
  if (input.csat === 'rated' || input.csat === 'unrated') filters.csat = input.csat
  return filters
}

/** The address (`?view=…&tag=…`) of the page. Absent filters are `undefined`, so spreading it clears old ones. */
export function supportFiltersToQuery(filters: SupportViewFilters) {
  return {
    view: filters.view === DEFAULT_SUPPORT_VIEW ? undefined : filters.view,
    address: filters.addressId,
    tag: filters.tagId,
    assignee: filters.assignee,
    priority: filters.priority,
    received: filters.receivedDays ? String(filters.receivedDays) : undefined,
    csat: filters.csat,
  }
}

export function supportFiltersFromQuery(query: Record<string, unknown>): SupportViewFilters {
  return normalizeSupportFilters({
    view: query.view,
    addressId: query.address,
    tagId: query.tag,
    assignee: query.assignee,
    priority: query.priority,
    receivedDays: query.received,
    csat: query.csat,
  })
}

/** Query of `GET /api/support/conversations`. */
export function supportFiltersToListParams(filters: SupportViewFilters) {
  const { addressId, ...rest } = filters
  return { ...rest, mailAddressId: addressId }
}

export function sameSupportFilters(a: SupportViewFilters, b: SupportViewFilters): boolean {
  const key = (filters: SupportViewFilters) => JSON.stringify(Object.entries(normalizeSupportFilters({ ...filters })))
  return key(a) === key(b)
}

/** Whether anything narrows the view. */
export function hasSupportFilters(filters: SupportViewFilters): boolean {
  return !sameSupportFilters(filters, { view: filters.view })
}
