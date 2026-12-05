/**
 * @openapi
 * /api/status/projects/{projectId}/monitors/{monitorId}/check:
 *   post:
 *     tags: [Status]
 *     summary: Check a status monitor now
 *     description: >
 *       Runs the check immediately and applies the result like a scheduled check (it can open or resolve an
 *       incident and send alerts). At most 6 per minute per monitor. 409 when the monitor is paused, a check is
 *       already running, or the monitor was paused or edited (or Status switched off) during the check, in which
 *       case the result is not kept. 404 when the monitor was deleted during the check. Project admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: checkStatusMonitorNow
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: monitorId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ result, monitor }`" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin, or Status is off }
 *       404: { description: Project or monitor not found }
 *       409: { description: Paused, a check is already running, or the monitor changed during the check }
 *       429: { description: Too many checks }
 */
import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusMonitor } from '~/server/database/schema/status'
import { getRateLimitStore } from '~/server/services/rate-limit'
import { serializeMonitor } from '~/server/services/status/queries'
import { checkMonitorNow } from '~/server/services/status/runner'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireStatusAccess, requireStatusMonitor } from '~/server/utils/status-access'

const CHECKS_PER_MINUTE = 6

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event, { admin: true })
  const monitor = await requireStatusMonitor(event, project.id)

  const allowed = await getRateLimitStore().consume(`status-check:${monitor.id}`, 60_000, CHECKS_PER_MINUTE)
  if (!allowed) {
    throw createError({
      statusCode: 429,
      statusMessage: 'Too Many Requests',
      data: createErrorResponse(ErrorCode.RATE_LIMITED, 'Too many checks for this monitor. Try again in a minute'),
    })
  }

  const outcome = await checkMonitorNow(monitor.id)
  if (outcome && !outcome.recorded) {
    const [still] = await db
      .select({ id: statusMonitor.id })
      .from(statusMonitor)
      .where(and(eq(statusMonitor.id, monitor.id), eq(statusMonitor.projectId, project.id)))
      .limit(1)
    if (!still) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse(ErrorCode.NOT_FOUND, 'The monitor was deleted during the check'),
      })
    }
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(
        ErrorCode.CONFLICT,
        'The monitor was paused, edited or Status was switched off during the check, so the result was not kept'
      ),
    })
  }
  if (!outcome) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(
        ErrorCode.CONFLICT,
        monitor.paused ? 'Resume the monitor to check it' : 'A check is already running. Try again shortly'
      ),
    })
  }
  return createSuccessResponse({
    result: {
      ok: outcome.result.ok,
      message: outcome.result.message,
      latencyMs: outcome.result.latencyMs,
      statusCode: outcome.result.statusCode ?? null,
    },
    monitor: serializeMonitor(outcome.monitor, { canManage: true }),
  })
})
