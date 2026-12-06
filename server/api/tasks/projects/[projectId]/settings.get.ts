/**
 * @openapi
 * /api/tasks/projects/{projectId}/settings:
 *   get:
 *     tags: [Tasks]
 *     summary: Get task settings
 *     description: >
 *       The project's task key and Done retention, created on first use with a key derived from the project name.
 *       Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskSettings
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "projectId, organizationId, key, doneRetentionDays, createdAt, updatedAt" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project not found }
 */
import { ensureTaskSettings } from '~/server/services/tasks/settings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  return createSuccessResponse(await ensureTaskSettings(project))
})
