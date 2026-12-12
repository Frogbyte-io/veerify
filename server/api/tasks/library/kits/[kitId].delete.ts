/**
 * @openapi
 * /api/tasks/library/kits/{kitId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a kit
 *     description: >
 *       Deletes a kit; its blueprints stay in the library. Only the person who added it and workspace owners /
 *       admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskKit
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: kitId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: organizationId
 *         schema: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *     responses:
 *       200: { description: "Deleted: { id }" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a member, or neither its creator nor a workspace admin" }
 *       404: { description: Kit not found }
 */
import { deleteKit } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { organizationId, actor } = await requireLibraryWorkspace(event)
  const kitId = getRouterParam(event, 'kitId') ?? ''
  await deleteKit(organizationId, kitId, actor)
  return createSuccessResponse({ id: kitId })
})
