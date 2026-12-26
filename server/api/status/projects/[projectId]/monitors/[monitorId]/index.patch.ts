/**
 * @openapi
 * /api/status/projects/{projectId}/monitors/{monitorId}:
 *   patch:
 *     tags: [Status]
 *     summary: Update, pause or resume a status monitor
 *     description: >
 *       Changes the name, `config` (same shape as on create; the type cannot change), interval, failure threshold
 *       or email alerts. Changing what is checked restarts the failure count and checks again within a minute.
 *       `paused: true` stops checks and closes an open incident without a recovery alert; `paused: false` resumes.
 *       `publicVisible` and `publicName` put it on the project's public status page (public projects only), with its
 *       uptime and outages of the last 90 days but never its name, target or failure messages.
 *       Project admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateStatusMonitor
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 80 }
 *               config: { type: object }
 *               intervalSeconds: { type: integer }
 *               failureThreshold: { type: integer, minimum: 1, maximum: 10 }
 *               emailAlerts: { type: boolean }
 *               paused: { type: boolean }
 *               publicVisible: { type: boolean, description: "List the monitor on the project's public status page; needs publicName" }
 *               publicName: { type: string, maxLength: 80, nullable: true, description: "What visitors see it called; the internal name is never public" }
 *     responses:
 *       200: { description: Updated monitor }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin, or Status is off }
 *       404: { description: Project or monitor not found }
 */
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusIncident, statusMonitor } from '~/server/database/schema/status'
import { isMonitorType } from '~/server/services/status/config'
import { clearPublicStatusCache } from '~/server/services/status/public-page'
import { serializeMonitor } from '~/server/services/status/queries'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireStatusAccess, requireStatusMonitor } from '~/server/utils/status-access'
import {
  invalidMonitor,
  resolveInterval,
  resolveMonitorConfig,
  resolvePublicFields,
  updateMonitorSchema,
} from '~/server/utils/status-monitor-input'
import { validateBody } from '~/server/utils/validation'

/** JSON with sorted object keys, so equal configs compare equal whatever their key order. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v
  )
}

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event, { admin: true })
  const existing = await requireStatusMonitor(event, project.id)
  const body = await validateBody(event, updateMonitorSchema)
  if (!isMonitorType(existing.type)) invalidMonitor('This monitor has an unknown type and cannot be edited')
  const type = existing.type

  const updated = await db.transaction(async (tx) => {
    // Lock the row first: this waits for a check being recorded and for a concurrent edit, so pause and resume
    // are decided from the current row. Clearing the lease below drops any later result in flight.
    const [current] = await tx
      .select()
      .from(statusMonitor)
      .where(and(eq(statusMonitor.id, existing.id), eq(statusMonitor.projectId, project.id)))
      .for('update')
    if (!current) return null
    const now = new Date()
    const changes: Partial<typeof statusMonitor.$inferInsert> = { updatedAt: now }
    let restart = false
    if (body.name !== undefined) changes.name = body.name
    if (body.emailAlerts !== undefined) changes.emailAlerts = body.emailAlerts
    if (body.publicVisible !== undefined || body.publicName !== undefined) {
      Object.assign(changes, resolvePublicFields(body, current))
    }
    // The edit dialog sends every field: only a real change to what is checked restarts the failure count.
    if (body.config !== undefined) {
      changes.config = resolveMonitorConfig(type, { ...current.config, ...body.config })
      if (stableJson(changes.config) !== stableJson(current.config)) restart = true
    }
    if (body.intervalSeconds !== undefined) {
      changes.intervalSeconds = resolveInterval(type, body.intervalSeconds)
      if (changes.intervalSeconds !== current.intervalSeconds) restart = true
    }
    if (body.failureThreshold !== undefined) {
      changes.failureThreshold = body.failureThreshold
      if (changes.failureThreshold !== current.failureThreshold) restart = true
    }

    const pausing = body.paused === true && !current.paused
    const resuming = body.paused === false && current.paused
    if (restart && !pausing) {
      // Settings changed: count failures afresh and check soon. Clearing the lease drops a result in flight.
      changes.consecutiveFailures = 0
      changes.nextCheckAt = now
      changes.claimedUntil = null
    }
    if (pausing) {
      changes.paused = true
      changes.status = 'paused'
      changes.statusChangedAt = now
      changes.consecutiveFailures = 0
      changes.claimedUntil = null
    }
    if (resuming) {
      changes.paused = false
      changes.status = 'pending'
      changes.statusChangedAt = now
      changes.consecutiveFailures = 0
      changes.nextCheckAt = now
      changes.claimedUntil = null
      // A heartbeat that was paused should not be down the moment it resumes.
      if (type === 'heartbeat') changes.lastHeartbeatAt = now
    }

    const [row] = await tx.update(statusMonitor).set(changes).where(eq(statusMonitor.id, current.id)).returning()
    // The row lock above already waited for any check being recorded, so its incident is visible here.
    if (pausing || resuming) {
      await tx
        .update(statusIncident)
        .set({ resolvedAt: now, resolution: 'paused' })
        .where(and(eq(statusIncident.monitorId, current.id), isNull(statusIncident.resolvedAt)))
    }
    return row
  })
  if (!updated) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Monitor not found'),
    })
  }

  clearPublicStatusCache(project.id)
  return createSuccessResponse(serializeMonitor(updated, { canManage: true }))
})
