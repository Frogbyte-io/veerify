import { observeGithubQuota, type rateLimitOf } from './http'

/**
 * The quota guard (Stage 07B): GitHub's `x-ratelimit-*` headers of every response made for an installation, kept in
 * this process's memory per installation row. Below 10% left, background reads for that installation (the reconcile,
 * comment and repository reads) wait until the window resets; person-triggered pushes and creates still go (design,
 * "Rate limits and failures"). Several instances each keep their own view; GitHub's own 403 / 429 still backs off.
 */

export const BACKGROUND_QUOTA_SHARE = 0.1

interface Quota {
  limit: number
  remaining: number
  resetAt: number
}

const quotas = new Map<string, Quota>()

export function recordQuota(key: string, headers: ReturnType<typeof rateLimitOf>) {
  if (headers.limit === null || headers.remaining === null || headers.resetAt === null || headers.limit <= 0) return
  quotas.set(key, { limit: headers.limit, remaining: headers.remaining, resetAt: headers.resetAt })
}

observeGithubQuota(recordQuota)

/**
 * When background reads for the installation row may run again: `null` when they may run now (no headers seen, the
 * window reset, or at least 10% left), else the reset time.
 */
export function backgroundReadsPausedUntil(key: string, now = Date.now()): number | null {
  const quota = quotas.get(key)
  if (!quota) return null
  if (quota.resetAt <= now) {
    quotas.delete(key)
    return null
  }
  return quota.remaining / quota.limit < BACKGROUND_QUOTA_SHARE ? quota.resetAt : null
}

/** Test seam. */
export function resetQuotas() {
  quotas.clear()
}
