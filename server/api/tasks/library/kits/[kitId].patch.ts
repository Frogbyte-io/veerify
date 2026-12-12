/**
 * @openapi
 * /api/tasks/library/kits/{kitId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Edit a kit
 *     description: >
 *       Renames a kit, changes its description, or replaces its blueprints and their order (`blueprintIds`). Any
 *       workspace member. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskKit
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
 *             properties:
 *               organizationId: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *               name: { type: string, minLength: 1, maxLength: 80, description: "Unique in the workspace, ignoring case" }
 *               description: { type: string, maxLength: 500 }
 *               blueprintIds: { type: array, maxItems: 100, items: { type: string }, description: "The kit's blueprints in order (replaces them)" }
 *     responses:
 *       200: { description: "The kit" }
 *       400: { description: "Validation failed or an unknown blueprint" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of the workspace }
 *       404: { description: Kit not found }
 *       409: { description: "A kit with this name exists (LIBRARY_KIT_NAME_TAKEN)" }
 */
import { updateKit } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { updateKitSchema } from '~/server/utils/task-library-input'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, updateKitSchema)
  const { organizationId } = await requireLibraryWorkspace(event, body.organizationId)
  return createSuccessResponse(await updateKit(organizationId, getRouterParam(event, 'kitId') ?? '', body))
})
