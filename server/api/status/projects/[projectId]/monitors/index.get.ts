/**
 * @openapi
 * /api/status/projects/{projectId}/monitors:
 *   get:
 *     tags: [Status]
 *     summary: List status monitors
 *     description: >
 *       Every monitor of the project with its current status, last check, 24 hour and 30 day uptime, one bar per
 *       day for the last 30 days and its open incident. Also returns whether the caller can manage monitors and
 *       gets alert emails. Any project member; the Status tool must be on. `heartbeatUrl` is only shown to project
 *       admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listStatusMonitors
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ monitors, canManage, subscribed, limits }`" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Status is off }
 *       404: { description: Project not found }
 */
import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusAlertSubscriber } from '~/server/database/schema/status'
import { MAX_MONITORS_PER_PROJECT } from '~/server/services/status/config'
import { listMonitorSummaries } from '~/server/services/status/queries'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { session, project, canManage } = await requireStatusAccess(event)
  const [monitors, subscription] = await Promise.all([
    listMonitorSummaries(project.id, { canManage }),
    db
      .select({ userId: statusAlertSubscriber.userId })
      .from(statusAlertSubscriber)
      .where(and(eq(statusAlertSubscriber.projectId, project.id), eq(statusAlertSubscriber.userId, session.user.id)))
      .limit(1),
  ])
  return createSuccessResponse({
    monitors,
    canManage,
    subscribed: subscription.length > 0,
    limits: { maxMonitors: MAX_MONITORS_PER_PROJECT },
  })
})
