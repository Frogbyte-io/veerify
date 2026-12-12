/**
 * @openapi
 * /api/tasks/library:
 *   get:
 *     tags: [Tasks]
 *     summary: Get the task library
 *     description: >
 *       The workspace's task library (Stage 12F): blueprints (title, description, type, priority, checklist, links,
 *       the kits they are in and the variables they use) and kits (name, description, blueprint ids in kit order),
 *       each in library order. Any workspace member. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskLibrary
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: organizationId
 *         schema: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *     responses:
 *       200: { description: "{ blueprints, kits, variables, canDeleteAll } (canDeleteAll: the caller may delete what others added)" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of the workspace }
 *       409: { description: No workspace yet }
 */
import { LIBRARY_VARIABLES } from '~/lib/task-library'
import { getLibrary } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { organizationId, actor } = await requireLibraryWorkspace(event)
  const library = await getLibrary(organizationId)
  return createSuccessResponse({
    ...library,
    variables: [...LIBRARY_VARIABLES],
    // Whether the caller may delete what others added (workspace owners and admins).
    canDeleteAll: actor.isAdmin,
  })
})
