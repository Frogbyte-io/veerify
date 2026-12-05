import type { DiscordMessage } from './payload'

/**
 * Posts one message to a Discord webhook. Never throws: every outcome is a `DiscordDeliveryResult`.
 *
 * Rate limits (https://discord.com/developers/docs/topics/rate-limits):
 * - A 429 carries `retry_after` (seconds) in the body and a `Retry-After` header. Short waits are retried in
 *   place; longer ones fail the delivery instead of holding a request open.
 * - `X-RateLimit-Remaining: 0` with `X-RateLimit-Reset-After` means the bucket is empty. The next send to the
 *   same webhook from this process waits (briefly) or is skipped instead of drawing a 429.
 * Every attempt is bounded by a short timeout, so a slow Discord never piles up work.
 */

export interface DiscordDeliveryOptions {
  fetch?: typeof fetch
  timeoutMs?: number
  /** Attempts in total, including retries after a 429. */
  maxAttempts?: number
  /** Longest rate-limit wait honoured in place; anything longer fails the delivery. */
  maxRetryWaitMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** Bucket state; defaults to one shared per process. */
  buckets?: Map<string, number>
}

export type DiscordDeliveryResult =
  | { ok: true; status: number }
  | {
      ok: false
      /** HTTP status, or undefined for timeouts and network errors. */
      status?: number
      /** 401/404: the webhook was deleted or its token is wrong. Repeated, it disables the webhook. */
      gone: boolean
      rateLimited: boolean
      error: string
    }

export const DISCORD_TIMEOUT_MS = 5000
export const DISCORD_MAX_ATTEMPTS = 3
export const DISCORD_MAX_RETRY_WAIT_MS = 5000

const sharedBuckets = new Map<string, number>()

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Milliseconds to wait after a 429, from the JSON body or the Retry-After header. */
export function retryAfterMs(body: unknown, headers: Headers): number | null {
  const fromBody =
    body && typeof body === 'object' && 'retry_after' in body
      ? Number((body as { retry_after: unknown }).retry_after)
      : NaN
  if (Number.isFinite(fromBody) && fromBody >= 0) return Math.ceil(fromBody * 1000)
  const fromHeader = Number(headers.get('retry-after'))
  if (Number.isFinite(fromHeader) && fromHeader >= 0 && headers.get('retry-after') !== null) {
    return Math.ceil(fromHeader * 1000)
  }
  return null
}

function bucketKey(url: string): string {
  // The webhook id; the token never becomes a map key that might end up in a heap dump label.
  return /\/webhooks\/(\d+)\//.exec(url)?.[1] ?? url
}

function discordErrorMessage(body: unknown): string | null {
  if (body && typeof body === 'object' && 'message' in body) {
    const message = (body as { message: unknown }).message
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 200)
  }
  return null
}

async function readJson(response: Response): Promise<unknown> {
  try {
    const text = await response.text()
    return text ? JSON.parse(text) : null
  } catch {
    return null
  }
}

export async function sendDiscordMessage(
  url: string,
  message: DiscordMessage,
  options: DiscordDeliveryOptions = {}
): Promise<DiscordDeliveryResult> {
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? DISCORD_TIMEOUT_MS
  const maxAttempts = Math.max(1, options.maxAttempts ?? DISCORD_MAX_ATTEMPTS)
  const maxWait = options.maxRetryWaitMs ?? DISCORD_MAX_RETRY_WAIT_MS
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now
  const buckets = options.buckets ?? sharedBuckets
  const key = bucketKey(url)

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    // Wait out a cooldown (ours or a concurrent sender's) within one bounded budget. Waiting never costs an
    // attempt; only POSTs do. The entry is deleted only if nobody replaced it meanwhile.
    let waited = 0
    for (;;) {
      const blockedUntil = buckets.get(key)
      if (blockedUntil === undefined) break
      const wait = blockedUntil - now()
      if (wait <= 0) {
        if (buckets.get(key) === blockedUntil) buckets.delete(key)
        break
      }
      if (waited + wait > maxWait) {
        return {
          ok: false,
          gone: false,
          rateLimited: true,
          error: `Rate limited by Discord; skipped (retry in ${Math.ceil(wait / 1000)}s)`,
        }
      }
      await sleep(wait)
      waited += wait
    }

    let response: Response
    try {
      response = await doFetch(`${url}?wait=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Veerify (discord-webhook)' },
        body: JSON.stringify(message),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      const timedOut = name === 'TimeoutError' || name === 'AbortError'
      return {
        ok: false,
        gone: false,
        rateLimited: false,
        error: timedOut ? `Discord did not answer within ${Math.round(timeoutMs / 1000)}s` : 'Could not reach Discord',
      }
    }

    const remaining = response.headers.get('x-ratelimit-remaining')
    const resetAfter = Number(response.headers.get('x-ratelimit-reset-after'))
    if (remaining === '0' && Number.isFinite(resetAfter) && resetAfter > 0) {
      buckets.set(key, now() + Math.ceil(resetAfter * 1000))
    }

    if (response.ok) {
      // Drain the body so the connection can be reused.
      await response.arrayBuffer().catch(() => undefined)
      return { ok: true, status: response.status }
    }

    const body = await readJson(response)

    if (response.status === 429) {
      const wait = retryAfterMs(body, response.headers) ?? 1000
      buckets.set(key, now() + wait)
      if (attempt < maxAttempts && wait <= maxWait) continue
      return {
        ok: false,
        status: 429,
        gone: false,
        rateLimited: true,
        error: `Rate limited by Discord (retry after ${Math.ceil(wait / 1000)}s)`,
      }
    }

    const detail = discordErrorMessage(body)
    if (response.status === 401 || response.status === 404) {
      return {
        ok: false,
        status: response.status,
        gone: true,
        rateLimited: false,
        error: `Discord rejected the webhook (${response.status}${detail ? `: ${detail}` : ''}). It may have been deleted.`,
      }
    }

    return {
      ok: false,
      status: response.status,
      gone: false,
      rateLimited: false,
      error: `Discord returned ${response.status}${detail ? `: ${detail}` : ''}`,
    }
  }

  // Unreachable: the loop returns on its last attempt.
  return { ok: false, gone: false, rateLimited: true, error: 'Rate limited by Discord' }
}
