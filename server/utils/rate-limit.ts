/**
 * Rate limiting utilities
 *
 * Implements a sliding window rate limiter. Storage is pluggable via
 * `server/services/rate-limit/` — an in-memory store (default, correct for a
 * single instance) or a Redis-backed store (correct across instances),
 * selected the same way the realtime driver is: `RATE_LIMIT_STORE` env var,
 * inferred from `REDIS_URL` when unset.
 */

import type { H3Event } from 'h3'
import { getRateLimitStore } from '~/server/services/rate-limit'
import { getClientIp } from './client-ip'
import { ErrorCode, createErrorResponse } from './response'

export interface RateLimitConfig {
  /**
   * Maximum number of requests allowed in the time window
   */
  maxRequests: number

  /**
   * Time window in seconds
   */
  windowSeconds: number

  /**
   * Optional identifier for different rate limit buckets
   */
  identifier?: string

  /**
   * Optional stable subject for traffic that shares a client IP, such as a
   * webhook provider delivering for many inboxes.
   */
  subject?: string
}

const SAFE_METHODS = new Set(['GET', 'HEAD'])

/**
 * The limit actually applied to this request. Safe reads (GET/HEAD) that use the shared default
 * bucket (no `identifier` or `subject`) move to the larger `rateLimits.read` bucket, so polling
 * and page loads don't spend the write budget. Named buckets, explicit subjects, limits with
 * fewer requests than `rateLimits.standard` and any window other than its one minute are applied
 * unchanged.
 */
export function effectiveRateLimit(event: H3Event, config: RateLimitConfig): RateLimitConfig {
  const sharedDefault = config.identifier === undefined && config.subject === undefined
  const method = (event.method ?? event.node.req.method ?? '').toUpperCase()
  // Only per-minute limits at least as loose as standard qualify; any other window is a deliberate
  // shape (60 per 30 s, 3000 per hour) and is kept.
  const standardLike =
    config.windowSeconds === rateLimits.standard.windowSeconds && config.maxRequests >= rateLimits.standard.maxRequests
  if (sharedDefault && SAFE_METHODS.has(method) && standardLike) {
    return rateLimits.read
  }
  return config
}

/**
 * Checks whether a client is within its rate limit for the given configuration.
 * Uses a sliding window algorithm.
 *
 * @param event - H3 event
 * @param config - Rate limit configuration
 * @returns True if the request is within limits; false if the limit has been exceeded
 */
export async function checkRateLimit(event: H3Event, config: RateLimitConfig): Promise<boolean> {
  const applied = effectiveRateLimit(event, config)
  const subject = applied.subject ?? getClientId(event)
  const key = `${applied.identifier ?? 'default'}:${subject}`
  const windowMs = applied.windowSeconds * 1000

  return getRateLimitStore().consume(key, windowMs, applied.maxRequests)
}

/**
 * Rate limit middleware — throws 429 if limit exceeded.
 *
 * @param event - H3 event
 * @param config - Rate limit configuration
 * @throws 429 Too Many Requests if rate limit exceeded
 */
export async function requireRateLimit(event: H3Event, config: RateLimitConfig): Promise<void> {
  const applied = effectiveRateLimit(event, config)
  const allowed = await checkRateLimit(event, applied)

  if (!allowed) {
    throw createError({
      statusCode: 429,
      statusMessage: 'Too Many Requests',
      data: createErrorResponse(ErrorCode.RATE_LIMITED, 'Rate limit exceeded. Please try again later.', {
        maxRequests: applied.maxRequests,
        windowSeconds: applied.windowSeconds,
      }),
    })
  }
}

/**
 * Gets a unique client identifier for rate limiting.
 *
 * @param event - H3 event
 * @returns Client identifier string
 */
function getClientId(event: H3Event): string {
  return getClientIp(event) ?? 'unknown'
}

/**
 * Common rate limit configurations
 */
export const rateLimits = {
  // Strict — for sensitive write operations (feedback submission, auth)
  strict: {
    maxRequests: 5,
    windowSeconds: 60, // 5 requests per minute
  },

  // Standard — for most write endpoints (comments, etc.)
  standard: {
    maxRequests: 60,
    windowSeconds: 60, // 60 requests per minute
  },

  // Read — applied automatically to GET/HEAD requests that use the shared default bucket (see
  // effectiveRateLimit). 5 requests/second sustained per client IP: room for several dashboard
  // tabs polling plus page loads, still a cap on scraping and DB load from one address.
  read: {
    maxRequests: 300,
    windowSeconds: 60, // 300 requests per minute
    identifier: 'read',
  },

  // Relaxed — for high-frequency interactions (voting, reads)
  relaxed: {
    maxRequests: 100,
    windowSeconds: 60, // 100 requests per minute
  },

  // Webhooks — for external webhook ingestion
  webhook: {
    maxRequests: 1000,
    windowSeconds: 60, // 1000 requests per minute
  },
} as const
