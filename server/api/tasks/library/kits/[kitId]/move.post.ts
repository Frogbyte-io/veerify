/**
 * @openapi
 * /api/tasks/library/kits/{kitId}/move:
 *   post:
 *     tags: [Tasks]
 *     summary: Reorder a kit
 *     description: >
 *       Places the kit after `afterId` among the workspace's kits (`null`: first). Any workspace member. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: moveTaskKit
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: kitId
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
 *       404: { description: "Kit (or afterId) not found" }
 */
import { moveKit } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { moveLibraryItemSchema } from '~/server/utils/task-library-input'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, moveLibraryItemSchema)
  const { organizationId } = await requireLibraryWorkspace(event, body.organizationId)
  const kitId = getRouterParam(event, 'kitId') ?? ''
  await moveKit(organizationId, kitId, body.afterId)
  return createSuccessResponse({ id: kitId })
})
