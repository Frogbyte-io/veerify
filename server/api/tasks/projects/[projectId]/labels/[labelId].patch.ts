/**
 * @openapi
 * /api/tasks/projects/{projectId}/labels/{labelId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Rename or recolour a task label
 *     description: >
 *       Renames and / or recolours a label; tasks keep it. Names stay unique in the project ignoring case. Project
 *       admins only; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskLabel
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 50 }
 *               color: { type: string, pattern: '^#[0-9a-fA-F]{6}$' }
 *     responses:
 *       200: { description: "The label. Label: id, projectId, name, color, taskCount, createdAt, updatedAt" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not a project admin, no access to this project, or Tasks is off" }
 *       404: { description: "Project or label not found" }
 *       409: { description: "LABEL_NAME_TAKEN: another label has this name" }
 */
import { updateLabel } from '~/server/services/tasks/labels'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { updateTaskLabelSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event, { admin: true })
  const body = await validateBody(event, updateTaskLabelSchema)
  const label = await updateLabel(project.id, getRouterParam(event, 'labelId') ?? '', body)
  await publishTasksChanged(project.id)
  return createSuccessResponse(label)
})
