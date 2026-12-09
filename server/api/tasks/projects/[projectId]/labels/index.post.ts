/**
 * @openapi
 * /api/tasks/projects/{projectId}/labels:
 *   post:
 *     tags: [Tasks]
 *     summary: Create a task label
 *     description: >
 *       Creates a label in the project. Names are trimmed, inner spaces collapsed, and unique in the project ignoring
 *       case. Without a colour, one of the preset colours is picked from the name. A project has at most 200 labels.
 *       Any project member (labels are created from the task's label picker); the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskLabel
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 50 }
 *               color: { type: string, pattern: '^#[0-9a-fA-F]{6}$', description: "Stored in lower case" }
 *     responses:
 *       201: { description: "Label created. Label: id, projectId, name, color, taskCount, createdAt, updatedAt" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 *       409: { description: "LABEL_NAME_TAKEN (a label with this name exists) or LABEL_LIMIT (200 labels)" }
 */
import { createLabel } from '~/server/services/tasks/labels'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { createTaskLabelSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, createTaskLabelSchema)
  const label = await createLabel(project.id, session.user.id, body)
  await publishTasksChanged(project.id)
  setResponseStatus(event, 201)
  return createSuccessResponse(label)
})
