/**
 * @openapi
 * /api/public/heartbeat/{token}:
 *   get:
 *     tags: [Status]
 *     summary: Send a heartbeat ping
 *     description: >
 *       Public. A scheduled job calls its heartbeat monitor's URL (GET, POST or HEAD, no body needed) every time it
 *       finishes. The monitor goes down when no ping arrives within its interval plus grace period, and recovers
 *       within a minute of the next ping. At most 30 pings per minute per URL and 300 per minute per client. Pings to a
 *       paused monitor are recorded (shown as the last ping) but do not change its status or send alerts.
 *     operationId: statusHeartbeatPing
 *     security: []
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ ok: true }`" }
 *       404: { description: Unknown heartbeat URL }
 *       405: { description: Method not allowed }
 *       429: { description: Too many pings }
 *   post:
 *     tags: [Status]
 *     summary: Send a heartbeat ping (POST)
 *     operationId: statusHeartbeatPingPost
 *     security: []
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ ok: true }`" }
 *       404: { description: Unknown heartbeat URL }
 *       429: { description: Too many pings }
 */
import { and, eq, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusMonitor } from '~/server/database/schema/status'
import { getRateLimitStore } from '~/server/services/rate-limit'
import { getClientIp } from '~/server/utils/rate-limit'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'

const PINGS_PER_MINUTE = 30
/** Coarse cap per client before the token lookup (a client may ping many monitors). */
const REQUESTS_PER_CLIENT_PER_MINUTE = 300
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/

export default defineEventHandler(async (event) => {
  const method = event.method
  if (method !== 'GET' && method !== 'POST' && method !== 'HEAD') {
    throw createError({
      statusCode: 405,
      statusMessage: 'Method Not Allowed',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Use GET, POST or HEAD'),
    })
  }
  setResponseHeader(event, 'cache-control', 'no-store')
  const token = getRouterParam(event, 'token') ?? ''
  const notFound = () =>
    createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Unknown heartbeat URL'),
    })
  if (!TOKEN.test(token)) throw notFound()
  const tooMany = (message: string) =>
    createError({
      statusCode: 429,
      statusMessage: 'Too Many Requests',
      data: createErrorResponse(ErrorCode.RATE_LIMITED, message),
    })

  const clientIp = getClientIp(event) ?? 'unknown'
  const clientAllowed = await getRateLimitStore().consume(
    `status-heartbeat-ip:${clientIp}`,
    60_000,
    REQUESTS_PER_CLIENT_PER_MINUTE
  )
  if (!clientAllowed) throw tooMany('Too many requests from this client. Try again in a minute')

  // Look the token up before the per-monitor limit, so random tokens never create per-monitor entries.
  const [known] = await db
    .select({ id: statusMonitor.id })
    .from(statusMonitor)
    .where(and(eq(statusMonitor.heartbeatToken, token), eq(statusMonitor.type, 'heartbeat')))
    .limit(1)
  if (!known) throw notFound()

  const allowed = await getRateLimitStore().consume(`status-heartbeat:${known.id}`, 60_000, PINGS_PER_MINUTE)
  if (!allowed) throw tooMany('Too many pings. Ping at most 30 times a minute')

  // One statement keyed by the token, so a ping racing a token rotation cannot land on the monitor.
  const now = sql`${new Date().toISOString()}::timestamp`
  const [monitor] = await db
    .update(statusMonitor)
    .set({
      lastHeartbeatAt: now,
      // A down heartbeat recovers on the next tick instead of waiting for its schedule.
      nextCheckAt: sql`CASE WHEN ${statusMonitor.status} = 'down' THEN ${now} ELSE ${statusMonitor.nextCheckAt} END`,
    })
    .where(and(eq(statusMonitor.heartbeatToken, token), eq(statusMonitor.type, 'heartbeat')))
    .returning({ id: statusMonitor.id })
  if (!monitor) throw notFound()
  return { ok: true }
})
