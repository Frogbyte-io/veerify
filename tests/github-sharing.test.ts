import { describe, expect, it } from 'vitest'

import { deliverySharesContent, stricterVisibility, visibilityOf } from '../server/services/github/sharing'

const unconfirmed = { contentSharedAt: null }
const confirmed = { contentSharedAt: new Date() }

describe('deliverySharesContent', () => {
  it('needs the confirmation whenever the delivery says private or internal, whatever was stored', () => {
    for (const incoming of ['private', 'internal'] as const) {
      expect(deliverySharesContent({ repoVisibility: 'public', ...unconfirmed }, incoming)).toBe(false)
      expect(deliverySharesContent({ repoVisibility: 'public', ...confirmed }, incoming)).toBe(true)
    }
  })

  it('otherwise follows the stored visibility', () => {
    expect(deliverySharesContent({ repoVisibility: 'public', ...unconfirmed }, 'public')).toBe(true)
    expect(deliverySharesContent({ repoVisibility: 'public', ...unconfirmed }, null)).toBe(true)
    expect(deliverySharesContent({ repoVisibility: 'private', ...unconfirmed }, null)).toBe(false)
    expect(deliverySharesContent({ repoVisibility: null, ...unconfirmed }, null)).toBe(false)
  })

  it('reads the visibility a payload states', () => {
    expect(visibilityOf({ visibility: 'internal', private: true })).toBe('internal')
    expect(visibilityOf({ private: true })).toBe('private')
    expect(visibilityOf({ private: false })).toBe('public')
    expect(visibilityOf({})).toBeNull()
  })

  it('stores the stricter of the listing and the recorded visibility on connect', () => {
    expect(stricterVisibility('public', null)).toBe('public')
    expect(stricterVisibility('public', 'internal')).toBe('internal')
    expect(stricterVisibility('internal', 'private')).toBe('private')
    // A listing stricter than what was recorded is kept (the recorded one alone would loosen it).
    expect(stricterVisibility('private', 'internal')).toBe('private')
    expect(stricterVisibility(null, null)).toBe('private')
    expect(stricterVisibility(null, 'internal')).toBe('private')
  })
})
