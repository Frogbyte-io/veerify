/**
 * @openapi
 * /api/status/projects/{projectId}/monitors/{monitorId}/heartbeat-token:
 *   post:
 *     tags: [Status]
 *     summary: Replace a heartbeat monitor's ping URL
 *     description: >
 *       Issues a new ping URL; the old one stops working at once. Heartbeat monitors only. Project admins only.
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: rotateStatusHeartbeatToken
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
 *       200: { description: Monitor with the new heartbeatUrl }
 *       400: { description: Not a heartbeat monitor }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin, or Status is off }
 *       404: { description: Project or monitor not found }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusMonitor } from '~/server/database/schema/status'
import { serializeMonitor } from '~/server/services/status/queries'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess, requireStatusMonitor } from '~/server/utils/status-access'
import { invalidMonitor, newHeartbeatToken } from '~/server/utils/status-monitor-input'

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event, { admin: true })
  const monitor = await requireStatusMonitor(event, project.id)
  if (monitor.type !== 'heartbeat') invalidMonitor('Only heartbeat monitors have a ping URL')
  const [updated] = await db
    .update(statusMonitor)
    .set({ heartbeatToken: newHeartbeatToken(), updatedAt: new Date() })
    .where(eq(statusMonitor.id, monitor.id))
    .returning()
  return createSuccessResponse(serializeMonitor(updated, { canManage: true }))
})
