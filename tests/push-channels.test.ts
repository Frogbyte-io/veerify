import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PUSH_CHANNELS, pushChannelFor } from '~/lib/push-channels'

/** The `NotificationType` union as written, so a new type without a channel fails here. */
const source = readFileSync(new URL('../server/utils/notifications.ts', import.meta.url), 'utf8')
const union = source.slice(source.indexOf('export type NotificationType ='), source.indexOf('/**\n * Merges'))
const types = [...union.matchAll(/\|\s*'([a-z_]+)'/g)].map((match) => match[1]!)

describe('push channels', () => {
  it('maps every notification type', () => {
    expect(types.length).toBeGreaterThan(10)
    const ids = PUSH_CHANNELS.map((channel) => channel.id)
    for (const type of types) {
      expect(ids).toContain(pushChannelFor(type))
      if (!['member_joined', 'order_update'].includes(type)) expect(pushChannelFor(type), type).not.toBe('general')
    }
  })

  it('falls back to general', () => {
    expect(pushChannelFor('something_new')).toBe('general')
    expect(pushChannelFor('toString')).toBe('general')
    expect(pushChannelFor(undefined)).toBe('general')
  })
})
