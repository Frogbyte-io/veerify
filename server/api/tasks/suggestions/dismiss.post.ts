/**
 * @openapi
 * /api/tasks/suggestions/dismiss:
 *   post:
 *     tags: [Tasks]
 *     summary: Not now (hide a suggestion)
 *     description: >
 *       Hides the task from Suggested for you while its reason stays the same: send the suggestion's `reasonKey`. When
 *       the reason changes (another person waits on it, a new date) it is suggested again. The task must be one the
 *       caller can open. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: dismissTaskSuggestion
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [taskId, reasonKey]
 *             properties:
 *               taskId: { type: string }
 *               reasonKey: { type: string, maxLength: 100 }
 *     responses:
 *       200: { description: "`{ taskId, reasonKey }`" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       404: { description: The task is not one the caller can open }
 *       409: { description: No workspace yet }
 */
import { z } from 'zod'
import { REASON_KEY_MAX } from '~/lib/task-suggestions'
import { dismissSuggestion } from '~/server/services/tasks/suggestions'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const schema = z.object({
  taskId: z.string().trim().min(1).max(200),
  reasonKey: z.string().trim().min(1).max(REASON_KEY_MAX),
})

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const body = await validateBody(event, schema)
  await dismissSuggestion(organizationId, session.user.id, body.taskId, body.reasonKey)
  return createSuccessResponse(body)
})
