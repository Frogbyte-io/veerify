/**
 * @openapi
 * /api/status/projects/{projectId}/monitors/{monitorId}:
 *   delete:
 *     tags: [Status]
 *     summary: Delete a status monitor
 *     description: >
 *       Deletes the monitor with its checks and incidents. No alert is sent. Project admins only. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteStatusMonitor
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
 *       200: { description: Monitor deleted }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin, or Status is off }
 *       404: { description: Project or monitor not found }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusMonitor } from '~/server/database/schema/status'
import { clearPublicStatusCache } from '~/server/services/status/public-page'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess, requireStatusMonitor } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireStatusAccess(event, { admin: true })
  const monitor = await requireStatusMonitor(event, project.id)
  await db.delete(statusMonitor).where(eq(statusMonitor.id, monitor.id))
  clearPublicStatusCache(project.id)
  return createSuccessResponse({ id: monitor.id, deleted: true })
})
