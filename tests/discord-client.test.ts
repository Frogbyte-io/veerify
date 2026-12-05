import { describe, expect, it, vi } from 'vitest'
import { retryAfterMs, sendDiscordMessage } from '~/server/services/discord/client'
import type { DiscordMessage } from '~/server/services/discord/payload'

const URL_ = 'https://discord.com/api/webhooks/123456789012345678/token-token-token-token-token'
const message: DiscordMessage = { username: 'Veerify', embeds: [{ title: 'hi' }], allowed_mentions: { parse: [] } }

function reply(status: number, body: unknown = null, headers: Record<string, string> = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function harness(responses: Array<Response | Error>, start = 1_000_000) {
  let clock = start
  const calls: Array<{ url: string; init: RequestInit }> = []
  const sleeps: number[] = []
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    const next = responses.shift()
    if (!next) throw new Error('no more responses')
    if (next instanceof Error) throw next
    return next
  })
  return {
    calls,
    sleeps,
    options: {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async (ms: number) => {
        sleeps.push(ms)
        clock += ms
      },
      now: () => clock,
      buckets: new Map<string, number>(),
    },
  }
}

describe('sendDiscordMessage', () => {
  it('posts JSON with wait=true and reports success', async () => {
    const h = harness([reply(200, { id: 'm1' })])
    const result = await sendDiscordMessage(URL_, message, h.options)
    expect(result).toEqual({ ok: true, status: 200 })
    expect(h.calls[0].url).toBe(`${URL_}?wait=true`)
    expect(h.calls[0].init.method).toBe('POST')
    expect(h.calls[0].init.redirect).toBe('error')
    expect(JSON.parse(String(h.calls[0].init.body))).toEqual(message)
  })

  it('retries after a short 429 using retry_after from the body', async () => {
    const h = harness([reply(429, { retry_after: 1.25, global: false }), reply(204)])
    const result = await sendDiscordMessage(URL_, message, h.options)
    expect(result.ok).toBe(true)
    expect(h.calls).toHaveLength(2)
    expect(h.sleeps).toEqual([1250])
  })

  it('falls back to the Retry-After header', async () => {
    const h = harness([reply(429, null, { 'retry-after': '2' }), reply(204)])
    await sendDiscordMessage(URL_, message, h.options)
    expect(h.sleeps).toEqual([2000])
  })

  it('gives up on a long 429 instead of holding the request open', async () => {
    const h = harness([reply(429, { retry_after: 60 })])
    const result = await sendDiscordMessage(URL_, message, h.options)
    expect(result).toMatchObject({ ok: false, status: 429, rateLimited: true, gone: false })
    expect(h.calls).toHaveLength(1)
    expect(h.sleeps).toEqual([])
  })

  it('stops after the attempt limit', async () => {
    const h = harness([
      reply(429, { retry_after: 0.1 }),
      reply(429, { retry_after: 0.1 }),
      reply(429, { retry_after: 0.1 }),
    ])
    const result = await sendDiscordMessage(URL_, message, { ...h.options, maxAttempts: 3 })
    expect(result).toMatchObject({ ok: false, rateLimited: true })
    expect(h.calls).toHaveLength(3)
  })

  it('skips a send while the bucket is empty for longer than the wait limit', async () => {
    const h = harness([reply(204, null, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '30' })])
    expect((await sendDiscordMessage(URL_, message, h.options)).ok).toBe(true)
    const second = await sendDiscordMessage(URL_, message, h.options)
    expect(second).toMatchObject({ ok: false, rateLimited: true })
    expect(h.calls).toHaveLength(1)
  })

  it('waits briefly for a bucket that resets soon', async () => {
    const h = harness([
      reply(204, null, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '0.5' }),
      reply(204),
    ])
    await sendDiscordMessage(URL_, message, h.options)
    const second = await sendDiscordMessage(URL_, message, h.options)
    expect(second.ok).toBe(true)
    expect(h.sleeps).toEqual([500])
  })

  it('honours a newer cooldown set while it slept', async () => {
    const h = harness([reply(204)])
    h.options.buckets.set('123456789012345678', 1_000_500)
    const realSleep = h.options.sleep
    h.options.sleep = async (ms: number) => {
      await realSleep(ms)
      // A concurrent 429 pushed the cooldown further out
      if (h.sleeps.length === 1) h.options.buckets.set('123456789012345678', 1_001_500)
    }
    const result = await sendDiscordMessage(URL_, message, h.options)
    expect(result.ok).toBe(true)
    expect(h.sleeps).toEqual([500, 1000])
    expect(h.calls).toHaveLength(1)
  })

  it('does not spend an attempt when another sender cleared the cooldown while it slept', async () => {
    const h = harness([reply(204)])
    h.options.buckets.set('123456789012345678', 1_000_500)
    const realSleep = h.options.sleep
    h.options.sleep = async (ms: number) => {
      await realSleep(ms)
      h.options.buckets.delete('123456789012345678')
    }
    const result = await sendDiscordMessage(URL_, message, { ...h.options, maxAttempts: 1 })
    expect(result.ok).toBe(true)
    expect(h.sleeps).toEqual([500])
    expect(h.calls).toHaveLength(1)
  })

  it.each([401, 404])('marks %i as gone', async (status) => {
    const h = harness([reply(status, { message: 'Unknown Webhook', code: 10015 })])
    const result = await sendDiscordMessage(URL_, message, h.options)
    expect(result).toMatchObject({ ok: false, status, gone: true })
    if (!result.ok) expect(result.error).toContain('Unknown Webhook')
  })

  it('reports other errors without marking the webhook gone', async () => {
    const h = harness([reply(400, { message: 'Invalid Form Body' })])
    const result = await sendDiscordMessage(URL_, message, h.options)
    expect(result).toMatchObject({
      ok: false,
      status: 400,
      gone: false,
      error: 'Discord returned 400: Invalid Form Body',
    })
  })

  it('reports timeouts without leaking the URL', async () => {
    const timeout = new Error('The operation was aborted due to timeout')
    timeout.name = 'TimeoutError'
    const h = harness([timeout])
    const result = await sendDiscordMessage(URL_, message, { ...h.options, timeoutMs: 3000 })
    expect(result).toMatchObject({ ok: false, gone: false, error: 'Discord did not answer within 3s' })
  })

  it('reports network errors generically', async () => {
    const h = harness([new TypeError(`fetch failed for ${URL_}`)])
    const result = await sendDiscordMessage(URL_, message, h.options)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).not.toContain('token')
  })

  it('passes a timeout signal to fetch', async () => {
    const h = harness([reply(204)])
    await sendDiscordMessage(URL_, message, h.options)
    expect(h.calls[0].init.signal).toBeInstanceOf(AbortSignal)
  })
})

describe('retryAfterMs', () => {
  it('prefers the body and rounds up', () => {
    expect(retryAfterMs({ retry_after: 0.3331 }, new Headers({ 'retry-after': '9' }))).toBe(334)
  })
  it('returns null when neither is present', () => {
    expect(retryAfterMs(null, new Headers())).toBeNull()
  })
})
