/**
 * @openapi
 * /api/tasks/library/blueprints/{blueprintId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a blueprint
 *     description: >
 *       Deletes a blueprint from the workspace's task library and its kits. Tasks added from it keep their content.
 *       Only the person who added it and workspace owners / admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskBlueprint
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: blueprintId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: organizationId
 *         schema: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *     responses:
 *       200: { description: "Deleted: { id }" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a member, or neither its creator nor a workspace admin" }
 *       404: { description: Blueprint not found }
 */
import { deleteBlueprint } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { organizationId, actor } = await requireLibraryWorkspace(event)
  const blueprintId = getRouterParam(event, 'blueprintId') ?? ''
  await deleteBlueprint(organizationId, blueprintId, actor)
  return createSuccessResponse({ id: blueprintId })
})
