import { describe, expect, it } from 'vitest'
import {
  hasSupportFilters,
  normalizeSupportFilters,
  receivedLabel,
  sameSupportFilters,
  supportFiltersFromQuery,
  supportFiltersToListParams,
  supportFiltersToQuery,
} from '../lib/support-saved-views'

const full = {
  view: 'unassigned',
  addressId: 'a1',
  tagId: 't1',
  assignee: 'none',
  priority: 'urgent',
  receivedDays: 7,
  csat: 'rated',
} as const

describe('Inbox list filters (#43)', () => {
  it('survive the address', () => {
    expect(supportFiltersFromQuery(supportFiltersToQuery(full))).toEqual(full)
    expect(supportFiltersToQuery(full).received).toBe('7')
    expect(supportFiltersToQuery({ view: 'inbox' }).view).toBeUndefined()
    expect(supportFiltersFromQuery({})).toEqual({ view: 'inbox' })
  })

  it('drop what is not a filter', () => {
    expect(
      normalizeSupportFilters({ view: 'nope', priority: 'huge', receivedDays: '0', csat: 'all', assignee: '', x: 1 })
    ).toEqual({ view: 'inbox' })
    expect(supportFiltersFromQuery({ tag: ['a', 'b'], received: '1.5' })).toEqual({ view: 'inbox' })
    expect(normalizeSupportFilters(null)).toEqual({ view: 'inbox' })
  })

  it('name the address the way the list route does', () => {
    const params = supportFiltersToListParams(full)
    expect(params).toMatchObject({ mailAddressId: 'a1', tagId: 't1', receivedDays: 7 })
    expect(params).not.toHaveProperty('addressId')
  })

  it('compare by value', () => {
    const { view, ...rest } = full
    expect(sameSupportFilters(full, { ...rest, view })).toBe(true)
    expect(sameSupportFilters(full, { ...full, tagId: undefined })).toBe(false)
    expect(hasSupportFilters({ view: 'resolved', tagId: undefined })).toBe(false)
    expect(hasSupportFilters({ view: 'inbox', priority: 'none' })).toBe(true)
  })

  it('label any number of days', () => {
    expect(receivedLabel(1)).toBe('Last 24 hours')
    expect(receivedLabel(14)).toBe('Last 14 days')
  })
})
