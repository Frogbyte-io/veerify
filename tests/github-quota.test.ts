import { afterEach, describe, expect, it, vi } from 'vitest'
import { githubRequest, GithubApiError, rateLimitOf } from '../server/services/github/http'
import { backoffMs, retryAt } from '../server/services/github/outbox'
import { backgroundReadsPausedUntil, recordQuota, resetQuotas } from '../server/services/github/quota'
import { labelChanges } from '../server/services/github/sync-outbound'
import { failureMessage } from '../server/services/github/sync-worker'

const config = { apiUrl: 'https://api.github.invalid' }

/** Answers every request with `status`; returns the mock, so tests can read what was sent (headers, redirect mode). */
function respond(status: number, headers: Record<string, string> = {}, body: unknown = {}) {
  const fetchMock = vi.fn(
    async (_url: URL | string, _init?: RequestInit) =>
      new Response(status === 304 ? null : JSON.stringify(body), { status, headers })
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetQuotas()
})

describe('GitHub rate limits and retries (Stage 07B)', () => {
  it('reads rate-limit headers into the error, never the body', async () => {
    respond(
      403,
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000', 'x-ratelimit-limit': '5000' },
      {
        message: 'token ghs_secret',
      }
    )
    const error = await githubRequest(config, { path: '/x', auth: { kind: 'none' } }).catch((e) => e)
    expect(error).toBeInstanceOf(GithubApiError)
    expect(error).toMatchObject({ status: 403, rateLimited: true, rateLimitReset: 1_800_000_000_000 })
    expect(String(error.message)).not.toContain('ghs_secret')
    respond(429, { 'retry-after': '30' })
    expect(await githubRequest(config, { path: '/x', auth: { kind: 'none' } }).catch((e) => e)).toMatchObject({
      status: 429,
      rateLimited: true,
      retryAfterMs: 30_000,
    })
    // A plain 403 (no access) is not a rate limit.
    respond(403)
    expect(await githubRequest(config, { path: '/x', auth: { kind: 'none' } }).catch((e) => e)).toMatchObject({
      rateLimited: false,
    })
  })

  it('answers 304 as no data when an ETag was sent, and a 301 is an error, never followed', async () => {
    const cached = respond(304, { etag: '"a"' })
    const answer = await githubRequest(config, { path: '/x', auth: { kind: 'none' }, etag: '"a"' })
    expect(answer.status).toBe(304)
    const sent = cached.mock.calls[0]![1]!
    expect((sent.headers as Record<string, string>)['If-None-Match']).toBe('"a"')
    const moved = respond(301, { location: 'https://api.github.invalid/repositories/1' })
    expect(await githubRequest(config, { path: '/x', auth: { kind: 'none' } }).catch((e) => e)).toMatchObject({
      status: 301,
    })
    // Asked once, never followed.
    expect(moved).toHaveBeenCalledTimes(1)
    expect(moved.mock.calls[0]![1]!.redirect).toBe('manual')
  })

  it('backs off from 60 s doubling to 15 minutes, honouring Retry-After and the reset', () => {
    expect([1, 2, 3, 4, 5, 8, 20].map(backoffMs)).toEqual([
      60_000, 120_000, 240_000, 480_000, 900_000, 900_000, 900_000,
    ])
    const now = 1_000_000
    expect(retryAt(1, { retryAfterMs: 5_000 }, now).getTime()).toBe(now + 5_000)
    expect(retryAt(1, { rateLimited: true, rateLimitReset: now + 600_000 }, now).getTime()).toBe(now + 600_000)
    expect(retryAt(3, {}, now).getTime()).toBe(now + 240_000)
  })

  it('pauses background reads below 10% of the quota until the reset', () => {
    const now = Date.now()
    const headers = (remaining: number) =>
      rateLimitOf(
        new Headers({
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': String(remaining),
          'x-ratelimit-reset': String(Math.floor(now / 1000) + 60),
        })
      )
    recordQuota('row', headers(600))
    expect(backgroundReadsPausedUntil('row', now)).toBeNull()
    recordQuota('row', headers(499))
    expect(backgroundReadsPausedUntil('row', now)).toBeGreaterThan(now)
    expect(backgroundReadsPausedUntil('other', now)).toBeNull()
    // After the reset the reads go again.
    expect(backgroundReadsPausedUntil('row', now + 120_000)).toBeNull()
  })

  it('swaps only Veerify’s own type and priority labels', () => {
    expect(labelChanges(['Type: Bug', 'frontend', 'type:story'], 'type', 'task')).toEqual({
      add: ['type:task'],
      remove: ['Type: Bug', 'type:story'],
    })
    expect(labelChanges(['priority:HIGH'], 'priority', 'high')).toEqual({ add: [], remove: [] })
    expect(labelChanges(['priority:high', 'priority: nonsense'], 'priority', 'none')).toEqual({
      add: [],
      remove: ['priority:high'],
    })
  })

  it('words failures in Veerify’s terms', () => {
    expect(failureMessage(new GithubApiError(0, 'x')).message).toBe('GitHub could not be reached')
    expect(failureMessage(new GithubApiError(503, 'x')).message).toBe('GitHub had an error')
    expect(failureMessage(new GithubApiError(403, 'x', { rateLimited: true })).status).toBe(429)
    expect(failureMessage(new Error('secret')).message).toBe('Veerify could not finish the sync')
  })
})
