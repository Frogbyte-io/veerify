import type { H3Event } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_TRUSTED_PROXIES,
  createTrustedProxyMatcher,
  getClientIp,
  normalizeIp,
  resolveClientIp,
} from '../server/utils/client-ip'

const defaults = createTrustedProxyMatcher(DEFAULT_TRUSTED_PROXIES.join(','))

function resolve(peer: string | undefined, forwardedFor?: string | string[], isTrusted = defaults) {
  return resolveClientIp({ peer, forwardedFor, isTrusted })
}

function makeEvent(peer: string | undefined, forwardedFor?: string): H3Event {
  return {
    node: {
      req: {
        headers: forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor },
        socket: { remoteAddress: peer },
      },
    },
  } as unknown as H3Event
}

describe('normalizeIp', () => {
  it('accepts plain IPv4 and IPv6', () => {
    expect(normalizeIp(' 203.0.113.9 ')).toBe('203.0.113.9')
    expect(normalizeIp('2001:DB8::1')).toBe('2001:db8::1')
  })

  it('unwraps IPv4-mapped IPv6, ports, brackets and zone ids', () => {
    expect(normalizeIp('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(normalizeIp('::FFFF:10.0.0.1')).toBe('10.0.0.1')
    expect(normalizeIp('203.0.113.9:443')).toBe('203.0.113.9')
    expect(normalizeIp('[2001:db8::1]:8080')).toBe('2001:db8::1')
    expect(normalizeIp('[2001:db8::1]')).toBe('2001:db8::1')
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1')
  })

  it('rejects values that are not IP addresses', () => {
    expect(normalizeIp('unknown')).toBeNull()
    expect(normalizeIp('')).toBeNull()
    expect(normalizeIp('999.1.1.1')).toBeNull()
    expect(normalizeIp('_hidden')).toBeNull()
  })
})

describe('createTrustedProxyMatcher', () => {
  it('matches single IPs and CIDRs for both families', () => {
    const match = createTrustedProxyMatcher('203.0.113.5, 10.1.0.0/16, 2001:db8::/32')
    expect(match('203.0.113.5')).toBe(true)
    expect(match('203.0.113.6')).toBe(false)
    expect(match('10.1.200.3')).toBe(true)
    expect(match('10.2.0.1')).toBe(false)
    expect(match('2001:db8:abcd::1')).toBe(true)
    expect(match('2001:db9::1')).toBe(false)
  })

  it('accepts IPv4-mapped entries as their IPv4 equivalent', () => {
    const match = createTrustedProxyMatcher('::ffff:192.0.2.1,::ffff:10.0.0.0/104')
    expect(match('192.0.2.1')).toBe(true)
    expect(match('10.9.9.9')).toBe(true)
    expect(match('11.0.0.1')).toBe(false)
  })

  it('trusts nothing for "none" and skips invalid entries instead of widening trust', () => {
    expect(createTrustedProxyMatcher('none')('127.0.0.1')).toBe(false)
    const match = createTrustedProxyMatcher('10.0.0.0/, 10.0.0.0/33, bogus, 1.2.3.4/8/1, 192.0.2.7')
    expect(match('10.0.0.1')).toBe(false)
    expect(match('8.8.8.8')).toBe(false)
    expect(match('192.0.2.7')).toBe(true)
  })

  it('defaults cover loopback and private ranges but not public addresses', () => {
    for (const ip of ['127.0.0.1', '10.0.1.5', '172.18.0.3', '192.168.1.1', '::1', 'fd00::1', 'fe80::1']) {
      expect(defaults(ip), ip).toBe(true)
    }
    for (const ip of ['203.0.113.1', '172.32.0.1', '2001:db8::1', '8.8.8.8']) {
      expect(defaults(ip), ip).toBe(false)
    }
  })
})

describe('resolveClientIp', () => {
  it('uses the socket peer and ignores forwarded headers when the peer is not trusted', () => {
    expect(resolve('203.0.113.7', '1.1.1.1')).toBe('203.0.113.7')
    expect(resolve('::ffff:203.0.113.7', '1.1.1.1')).toBe('203.0.113.7')
  })

  it('takes the rightmost untrusted hop, ignoring spoofed entries on the left', () => {
    // The client sent "X-Forwarded-For: 6.6.6.6"; Traefik appended the real client.
    expect(resolve('10.0.1.2', '6.6.6.6, 198.51.100.4')).toBe('198.51.100.4')
  })

  it('skips several trusted hops', () => {
    expect(resolve('10.0.1.2', '6.6.6.6, 198.51.100.4, 172.18.0.5, 10.0.0.9')).toBe('198.51.100.4')
  })

  it('reads repeated X-Forwarded-For headers as one list', () => {
    expect(resolve('10.0.1.2', ['6.6.6.6', '198.51.100.4, 10.0.0.9'])).toBe('198.51.100.4')
  })

  it('handles IPv6 and IPv4-mapped hops', () => {
    expect(resolve('::1', '2001:db8::66, 2001:db8::7')).toBe('2001:db8::7')
    expect(resolve('::ffff:172.18.0.2', '::ffff:198.51.100.4')).toBe('198.51.100.4')
    expect(resolve('fd00::2', '[2001:db8::7]:5555, fd00::3')).toBe('2001:db8::7')
  })

  it('uses the trusted peer itself when there is no forwarded header (local dev, Playwright)', () => {
    expect(resolve('127.0.0.1')).toBe('127.0.0.1')
    expect(resolve('::ffff:127.0.0.1', '')).toBe('127.0.0.1')
  })

  it('stops at a malformed entry and keeps the last reliably reported address', () => {
    expect(resolve('10.0.1.2', '198.51.100.4, garbage')).toBe('10.0.1.2')
    expect(resolve('10.0.1.2', '6.6.6.6, garbage, 10.0.0.9')).toBe('10.0.0.9')
  })

  it('returns the leftmost hop when every hop is trusted', () => {
    expect(resolve('10.0.1.2', '192.168.1.20, 10.0.0.9')).toBe('192.168.1.20')
  })

  it('trusts in-process requests (empty peer) to carry the caller IP', () => {
    expect(resolve('', '198.51.100.4')).toBe('198.51.100.4')
    expect(resolve('', '6.6.6.6, 198.51.100.4, 10.0.0.9')).toBe('198.51.100.4')
    expect(resolve('')).toBeUndefined()
  })

  it('returns undefined when the peer is unknown, without trusting headers', () => {
    expect(resolve(undefined, '198.51.100.4')).toBeUndefined()
  })

  it('ignores headers entirely when no proxy is trusted', () => {
    expect(resolve('127.0.0.1', '198.51.100.4', createTrustedProxyMatcher('none'))).toBe('127.0.0.1')
  })
})

describe('getClientIp', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('applies the default trusted ranges when TRUSTED_PROXIES is unset or empty', () => {
    vi.stubEnv('TRUSTED_PROXIES', '')
    expect(getClientIp(makeEvent('172.18.0.4', '6.6.6.6, 198.51.100.4'))).toBe('198.51.100.4')
    expect(getClientIp(makeEvent('203.0.113.9', '198.51.100.4'))).toBe('203.0.113.9')
  })

  it('honours a configured TRUSTED_PROXIES list', () => {
    vi.stubEnv('TRUSTED_PROXIES', '203.0.113.9')
    expect(getClientIp(makeEvent('203.0.113.9', '198.51.100.4'))).toBe('198.51.100.4')
    expect(getClientIp(makeEvent('172.18.0.4', '198.51.100.4'))).toBe('172.18.0.4')
  })

  it('ignores X-Forwarded-For with TRUSTED_PROXIES=none', () => {
    vi.stubEnv('TRUSTED_PROXIES', 'none')
    expect(getClientIp(makeEvent('127.0.0.1', '198.51.100.4'))).toBe('127.0.0.1')
  })
})

describe('getClientIp on in-process requests', () => {
  it("sees h3's mock socket as in-process and reads the forwarded caller IP", async () => {
    const { createApp, eventHandler, toWebHandler } = await import('h3')
    const app = createApp().use(eventHandler((event) => ({ ip: getClientIp(event) ?? null })))
    const handle = toWebHandler(app)

    const forwarded = await handle(
      new Request('http://local.test/', { headers: { 'x-forwarded-for': '198.51.100.4' } })
    )
    expect(await forwarded.json()).toEqual({ ip: '198.51.100.4' })

    const bare = await handle(new Request('http://local.test/'))
    expect(await bare.json()).toEqual({ ip: null })
  })
})
