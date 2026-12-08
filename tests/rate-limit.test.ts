import type { H3Event } from 'h3'
import type Redis from 'ioredis'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { setRateLimitStore } from '../server/services/rate-limit'
import { createMemoryStore } from '../server/services/rate-limit/stores/memory'
import { createRedisStore } from '../server/services/rate-limit/stores/redis'
import type { RateLimitStore } from '../server/services/rate-limit/types'
import { checkRateLimit, effectiveRateLimit, rateLimits, requireRateLimit } from '../server/utils/rate-limit'

function makeEvent(ip = '203.0.113.1', method?: string): H3Event {
  return {
    method,
    node: {
      req: {
        headers: {},
        socket: { remoteAddress: ip },
      },
    },
  } as unknown as H3Event
}

function makeFakeRedis(evalImpl: (...args: unknown[]) => Promise<unknown>): Redis {
  return { eval: vi.fn(evalImpl) } as unknown as Redis
}

// `createError` is one of Nuxt's server auto-imports; stub it the way the
// other server-util tests do, since plain vitest has no Nuxt runtime.
vi.stubGlobal('createError', (input: any) => {
  const err = new Error(input?.statusMessage || 'Request failed') as any
  Object.assign(err, input)
  return err
})

describe('memory rate limit store', () => {
  it('allows requests up to the limit and denies the next one in the same window', async () => {
    const store = createMemoryStore()

    expect(await store.consume('k1', 60_000, 2)).toBe(true)
    expect(await store.consume('k1', 60_000, 2)).toBe(true)
    expect(await store.consume('k1', 60_000, 2)).toBe(false)
  })

  it('keeps separate windows per key', async () => {
    const store = createMemoryStore()

    expect(await store.consume('a', 60_000, 1)).toBe(true)
    expect(await store.consume('b', 60_000, 1)).toBe(true)
    expect(await store.consume('a', 60_000, 1)).toBe(false)
  })

  it('allows requests again once the window has slid past old entries', async () => {
    const store = createMemoryStore()
    const nowSpy = vi.spyOn(Date, 'now')

    nowSpy.mockReturnValue(0)
    expect(await store.consume('k2', 1_000, 1)).toBe(true)
    expect(await store.consume('k2', 1_000, 1)).toBe(false)

    nowSpy.mockReturnValue(1_001)
    expect(await store.consume('k2', 1_000, 1)).toBe(true)

    nowSpy.mockRestore()
  })
})

describe('redis rate limit store', () => {
  it('runs the sliding-window script atomically via EVAL with one key', async () => {
    const client = makeFakeRedis(async () => 1)
    const store = createRedisStore(client)

    await store.consume('rl:1.2.3.4', 60_000, 5)

    expect(client.eval).toHaveBeenCalledTimes(1)
    const call = (client.eval as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(call[1]).toBe(1) // numkeys
    expect(call[2]).toBe('rl:1.2.3.4') // KEYS[1]
    expect(call[4]).toBe('60000') // ARGV[2] window
    expect(call[5]).toBe('5') // ARGV[3] max
  })

  it('maps a script result of 1 to allowed and 0 to denied', async () => {
    const allow = createRedisStore(makeFakeRedis(async () => 1))
    const deny = createRedisStore(makeFakeRedis(async () => 0))

    expect(await allow.consume('k', 1_000, 1)).toBe(true)
    expect(await deny.consume('k', 1_000, 1)).toBe(false)
  })

  it('gives each request a unique sorted-set member even within the same millisecond', async () => {
    const client = makeFakeRedis(async () => 1)
    const store = createRedisStore(client)
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)

    await store.consume('k', 1_000, 5)
    await store.consume('k', 1_000, 5)

    const calls = (client.eval as ReturnType<typeof vi.fn>).mock.calls
    expect(calls[0][6]).not.toBe(calls[1][6])

    nowSpy.mockRestore()
  })

  it('fails open when Redis is unreachable, so a broker outage never becomes an API outage', async () => {
    const client = makeFakeRedis(async () => {
      throw new Error('connection lost')
    })
    const store = createRedisStore(client)

    await expect(store.consume('k', 60_000, 5)).resolves.toBe(true)
  })

  it('fails open on an EVAL timeout without disconnecting the shared client', async () => {
    vi.useFakeTimers()
    try {
      const disconnect = vi.fn()
      const connect = vi.fn()
      const client = {
        eval: vi.fn(() => new Promise<never>(() => {})),
        disconnect,
        connect,
      } as unknown as Redis
      const store = createRedisStore(client)

      const pending = store.consume('k', 60_000, 5)
      await vi.advanceTimersByTimeAsync(1_000)

      await expect(pending).resolves.toBe(true)
      expect(disconnect).not.toHaveBeenCalled()
      expect(connect).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('checkRateLimit / requireRateLimit call-site contract', () => {
  afterEach(() => {
    setRateLimitStore(null)
  })

  it('delegates to the configured store with a windowMs derived from windowSeconds', async () => {
    const consume = vi.fn(async () => true)
    const fakeStore: RateLimitStore = { name: 'fake', consume }
    setRateLimitStore(fakeStore)

    await checkRateLimit(makeEvent(), { maxRequests: 5, windowSeconds: 60, identifier: 'test' })

    expect(consume).toHaveBeenCalledWith('test:203.0.113.1', 60_000, 5)
  })

  it('defaults the bucket identifier to "default" when none is given', async () => {
    const consume = vi.fn(async () => true)
    setRateLimitStore({ name: 'fake', consume })

    await checkRateLimit(makeEvent(), { maxRequests: 5, windowSeconds: 60 })

    expect(consume).toHaveBeenCalledWith('default:203.0.113.1', 60_000, 5)
  })

  it('uses an explicit subject to isolate shared-provider webhook traffic by inbox', async () => {
    const consume = vi.fn(async () => true)
    setRateLimitStore({ name: 'fake', consume })

    await checkRateLimit(makeEvent('198.51.100.20'), {
      maxRequests: 120,
      windowSeconds: 60,
      identifier: 'support-inbound',
      subject: 'inbox-a',
    } as any)
    await checkRateLimit(makeEvent('198.51.100.20'), {
      maxRequests: 120,
      windowSeconds: 60,
      identifier: 'support-inbound',
      subject: 'inbox-b',
    } as any)

    expect(consume).toHaveBeenNthCalledWith(1, 'support-inbound:inbox-a', 60_000, 120)
    expect(consume).toHaveBeenNthCalledWith(2, 'support-inbound:inbox-b', 60_000, 120)
  })

  it('requireRateLimit throws a 429 when the store denies the request', async () => {
    setRateLimitStore({ name: 'fake', consume: async () => false })

    await expect(requireRateLimit(makeEvent(), rateLimits.standard)).rejects.toMatchObject({
      statusCode: 429,
    })
  })

  it('requireRateLimit does not throw when the store allows the request', async () => {
    setRateLimitStore({ name: 'fake', consume: async () => true })

    await expect(requireRateLimit(makeEvent(), rateLimits.standard)).resolves.toBeUndefined()
  })
})

describe('separate read bucket', () => {
  afterEach(() => {
    setRateLimitStore(null)
  })

  it('moves GET and HEAD on the shared default bucket to the larger read bucket', async () => {
    const consume = vi.fn(async () => true)
    setRateLimitStore({ name: 'fake', consume })

    await checkRateLimit(makeEvent('203.0.113.1', 'GET'), rateLimits.standard)
    await checkRateLimit(makeEvent('203.0.113.1', 'head'), rateLimits.relaxed)

    expect(consume).toHaveBeenNthCalledWith(1, 'read:203.0.113.1', 60_000, 300)
    expect(consume).toHaveBeenNthCalledWith(2, 'read:203.0.113.1', 60_000, 300)
  })

  it('keeps writes on the default bucket, so reads never spend the write budget', async () => {
    const consume = vi.fn(async () => true)
    setRateLimitStore({ name: 'fake', consume })

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      await checkRateLimit(makeEvent('203.0.113.1', method), rateLimits.standard)
    }

    expect(consume).toHaveBeenCalledTimes(5)
    for (const call of consume.mock.calls) expect(call).toEqual(['default:203.0.113.1', 60_000, 60])
  })

  it('leaves named buckets, explicit subjects, stricter limits and other windows unchanged on reads', () => {
    const get = makeEvent('203.0.113.1', 'GET')
    const named = { ...rateLimits.relaxed, identifier: 'public-review-go' }
    const subject = { ...rateLimits.standard, subject: 'key-1' }
    const stricter = { maxRequests: 10, windowSeconds: 60 }
    const longerWindow = { maxRequests: 60, windowSeconds: 3600 }
    const shorterWindow = { maxRequests: 60, windowSeconds: 30 }

    expect(effectiveRateLimit(get, named)).toBe(named)
    expect(effectiveRateLimit(get, subject)).toBe(subject)
    expect(effectiveRateLimit(get, stricter)).toBe(stricter)
    expect(effectiveRateLimit(get, longerWindow)).toBe(longerWindow)
    expect(effectiveRateLimit(get, shorterWindow)).toBe(shorterWindow)
    expect(effectiveRateLimit(get, rateLimits.strict)).toBe(rateLimits.strict)
  })

  it('denies the 301st read in a window while writes still go through', async () => {
    setRateLimitStore(createMemoryStore())
    const get = makeEvent('203.0.113.50', 'GET')
    const post = makeEvent('203.0.113.50', 'POST')

    for (let i = 0; i < 300; i++) expect(await checkRateLimit(get, rateLimits.standard)).toBe(true)
    expect(await checkRateLimit(get, rateLimits.standard)).toBe(false)
    expect(await checkRateLimit(post, rateLimits.standard)).toBe(true)
  })

  it('reports the read limit in the 429 body', async () => {
    setRateLimitStore({ name: 'fake', consume: async () => false })

    await expect(requireRateLimit(makeEvent('203.0.113.1', 'GET'), rateLimits.standard)).rejects.toMatchObject({
      statusCode: 429,
      data: { error: { details: { maxRequests: 300, windowSeconds: 60 } } },
    })
  })
})

describe('read bucket on real h3 events', () => {
  afterEach(() => {
    setRateLimitStore(null)
  })

  it("classifies by the request method on Nitro's local fetch path (the /mcp bridge)", async () => {
    const { fetchNodeRequestHandler } = await import('node-mock-http')
    const { createApp, eventHandler, toNodeListener } = await import('h3')
    const consume = vi.fn(async () => true)
    setRateLimitStore({ name: 'fake', consume })
    const app = createApp().use(
      eventHandler(async (event) => {
        await requireRateLimit(event, rateLimits.standard)
        return { ok: true }
      })
    )
    // Nitro passes its h3 listener the same way (the mock response types differ only nominally).
    const listener = toNodeListener(app) as unknown as Parameters<typeof fetchNodeRequestHandler>[0]
    const headers = { 'x-forwarded-for': '198.51.100.4' }

    for (const method of ['GET', 'HEAD', 'POST', 'DELETE']) {
      const response = await fetchNodeRequestHandler(listener, '/api/projects', { method, headers })
      expect(response.status, method).toBe(200)
    }

    expect(consume.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      'read:198.51.100.4',
      'read:198.51.100.4',
      'default:198.51.100.4',
      'default:198.51.100.4',
    ])
  })
})
