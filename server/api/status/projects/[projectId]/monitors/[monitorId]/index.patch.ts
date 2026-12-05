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
import { serializeMonitor } from '~/server/services/status/queries'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess, requireStatusMonitor } from '~/server/utils/status-access'
import {
  invalidMonitor,
  resolveInterval,
  resolveMonitorConfig,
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

  const now = new Date()
  const changes: Partial<typeof statusMonitor.$inferInsert> = { updatedAt: now }
  let restart = false
  if (body.name !== undefined) changes.name = body.name
  if (body.emailAlerts !== undefined) changes.emailAlerts = body.emailAlerts
  // The edit dialog sends every field: only a real change to what is checked restarts the failure count.
  if (body.config !== undefined) {
    changes.config = resolveMonitorConfig(type, { ...existing.config, ...body.config })
    if (stableJson(changes.config) !== stableJson(existing.config)) restart = true
  }
  if (body.intervalSeconds !== undefined) {
    changes.intervalSeconds = resolveInterval(type, body.intervalSeconds)
    if (changes.intervalSeconds !== existing.intervalSeconds) restart = true
  }
  if (body.failureThreshold !== undefined) {
    changes.failureThreshold = body.failureThreshold
    if (changes.failureThreshold !== existing.failureThreshold) restart = true
  }

  const pausing = body.paused === true && !existing.paused
  const resuming = body.paused === false && existing.paused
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

  const updated = await db.transaction(async (tx) => {
    // Monitor first: this waits for a check being recorded (it holds the row lock) and then clears the lease,
    // so the incident update below sees any incident that check opened and no later check can open one.
    const [row] = await tx.update(statusMonitor).set(changes).where(eq(statusMonitor.id, existing.id)).returning()
    if (pausing || resuming) {
      await tx
        .update(statusIncident)
        .set({ resolvedAt: now, resolution: 'paused' })
        .where(and(eq(statusIncident.monitorId, existing.id), isNull(statusIncident.resolvedAt)))
    }
    return row
  })

  return createSuccessResponse(serializeMonitor(updated, { canManage: true }))
})
