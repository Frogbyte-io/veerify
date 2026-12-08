import { describe, expect, it } from 'vitest'

import { deliverySharesContent, visibilityOf } from '../server/services/github/sharing'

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
})
