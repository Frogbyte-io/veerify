/**
 * @openapi
 * /api/tasks/library/starter-kit:
 *   post:
 *     tags: [Tasks]
 *     summary: Add the example hardware kit
 *     description: >
 *       Adds an example kit, "Board revision (example)", with eight blueprints for a new circuit board revision that
 *       use the {product}, {rev} and {folder} variables. Never added automatically; edit or delete it freely. Any
 *       workspace member. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: addTaskLibraryStarterKit
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               organizationId: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *     responses:
 *       201: { description: "The kit" }
 *       400: { description: "The library is full (LIBRARY_LIMIT)" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of the workspace }
 *       409: { description: "The example kit is already there (LIBRARY_KIT_NAME_TAKEN)" }
 */
import { addStarterKit } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { workspaceBodySchema } from '~/server/utils/task-library-input'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, workspaceBodySchema)
  const { session, organizationId } = await requireLibraryWorkspace(event, body.organizationId)
  const kit = await addStarterKit(organizationId, session.user.id)
  setResponseStatus(event, 201)
  return createSuccessResponse(kit)
})
