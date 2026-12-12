/**
 * @openapi
 * /api/tasks/library/blueprints/{blueprintId}/move:
 *   post:
 *     tags: [Tasks]
 *     summary: Reorder a blueprint
 *     description: >
 *       Places the blueprint after `afterId` in the library order (`null`: first). Any workspace member. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: moveTaskBlueprint
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: blueprintId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [afterId]
 *             properties:
 *               organizationId: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *               afterId: { type: string, nullable: true }
 *     responses:
 *       200: { description: "Moved: { id }" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of the workspace }
 *       404: { description: "Blueprint (or afterId) not found" }
 */
import { moveBlueprint } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { moveLibraryItemSchema } from '~/server/utils/task-library-input'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, moveLibraryItemSchema)
  const { organizationId } = await requireLibraryWorkspace(event, body.organizationId)
  const blueprintId = getRouterParam(event, 'blueprintId') ?? ''
  await moveBlueprint(organizationId, blueprintId, body.afterId)
  return createSuccessResponse({ id: blueprintId })
})
