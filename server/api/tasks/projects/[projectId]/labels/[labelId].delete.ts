/**
 * @openapi
 * /api/tasks/projects/{projectId}/labels/{labelId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a task label
 *     description: >
 *       Deletes a label and takes it off every task. Saved views drop it from their label filter the next time they
 *       are saved, and ignore it until then. Project admins only; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskLabel
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: labelId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Deleted. Data: removedFrom (how many live tasks carried the label)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, no access to this project, or Tasks is off" }
 *       404: { description: "Project or label not found" }
 */
import { deleteLabel } from '~/server/services/tasks/labels'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event, { admin: true })
  const result = await deleteLabel(project.id, getRouterParam(event, 'labelId') ?? '')
  await publishTasksChanged(project.id)
  return createSuccessResponse(result)
})
