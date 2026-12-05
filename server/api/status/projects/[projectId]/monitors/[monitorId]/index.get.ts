/**
 * @openapi
 * /api/status/projects/{projectId}/monitors/{monitorId}:
 *   get:
 *     tags: [Status]
 *     summary: Get a status monitor with its history
 *     description: >
 *       The monitor plus 24 hour, 30 day and 90 day uptime, one bar per day for 90 days, hourly response times
 *       for 7 days, the 50 latest checks and the 20 latest incidents. Any project member; the Status tool must
 *       be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getStatusMonitor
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
 *       200: { description: Monitor detail }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Status is off }
 *       404: { description: Project or monitor not found }
 */
import { getMonitorDetail } from '~/server/services/status/queries'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess, requireStatusMonitor } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { project, canManage } = await requireStatusAccess(event)
  const monitor = await requireStatusMonitor(event, project.id)
  return createSuccessResponse({ ...(await getMonitorDetail(monitor, { canManage })), canManage })
})
