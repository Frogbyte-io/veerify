/**
 * @openapi
 * /api/tasks/library/kits:
 *   post:
 *     tags: [Tasks]
 *     summary: Add a kit to the task library
 *     description: >
 *       Adds a kit (a named, ordered group of blueprints) at the end of the workspace's kits. Any workspace member.
 *       Up to 50 kits per workspace and 100 blueprints per kit. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskKit
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               organizationId: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *               name: { type: string, minLength: 1, maxLength: 80, description: "Unique in the workspace, ignoring case" }
 *               description: { type: string, maxLength: 500 }
 *               blueprintIds: { type: array, maxItems: 100, items: { type: string }, description: "The kit's blueprints in order (replaces them)" }
 *     responses:
 *       201: { description: "The kit" }
 *       400: { description: "Validation failed, an unknown blueprint, or too many kits (LIBRARY_LIMIT)" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of the workspace }
 *       409: { description: "A kit with this name exists (LIBRARY_KIT_NAME_TAKEN)" }
 */
import { createKit } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { createKitSchema } from '~/server/utils/task-library-input'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, createKitSchema)
  const { session, organizationId } = await requireLibraryWorkspace(event, body.organizationId)
  const kit = await createKit(organizationId, session.user.id, body)
  setResponseStatus(event, 201)
  return createSuccessResponse(kit)
})
