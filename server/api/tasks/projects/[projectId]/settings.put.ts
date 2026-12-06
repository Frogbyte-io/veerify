/**
 * @openapi
 * /api/tasks/projects/{projectId}/settings:
 *   put:
 *     tags: [Tasks]
 *     summary: Update task settings
 *     description: >
 *       Changes the task key (2-10 uppercase letters or digits, starting with a letter, unique in the workspace) or
 *       how many days Done tasks stay on the board (1-365). Project admins only; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskSettings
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
 *             properties:
 *               key: { type: string, pattern: '^[A-Z][A-Z0-9]{1,9}$' }
 *               doneRetentionDays: { type: integer, minimum: 1, maximum: 365 }
 *     responses:
 *       200: { description: The updated settings }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin, or Tasks is off }
 *       404: { description: Project not found }
 *       409: { description: Key already used by another project }
 */
import { ensureTaskSettings, updateTaskSettings } from '~/server/services/tasks/settings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { updateTaskSettingsSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event, { admin: true })
  const body = await validateBody(event, updateTaskSettingsSchema)
  await ensureTaskSettings(project)
  const settings = await updateTaskSettings(project.id, project.organizationId, body)
  await publishTasksChanged(project.id)
  return createSuccessResponse(settings)
})
