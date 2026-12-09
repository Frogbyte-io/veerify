/**
 * @openapi
 * /api/tasks/projects/{projectId}/labels:
 *   get:
 *     tags: [Tasks]
 *     summary: List task labels
 *     description: >
 *       The project's task labels by name, each with how many live tasks carry it. Any project member; the Tasks
 *       tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskLabels
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Array of labels. Label: id, projectId, name, color (#rrggbb), taskCount, createdAt, updatedAt" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 */
import { listLabels } from '~/server/services/tasks/labels'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  return createSuccessResponse(await listLabels(project.id))
})
