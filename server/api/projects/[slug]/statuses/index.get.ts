/**
 * @openapi
 * /api/projects/{slug}/statuses:
 *   get:
 *     tags: [Projects]
 *     summary: List statuses
 *     description: >
 *       Lists the project's feedback statuses; when none are customised, the system statuses are returned with null ids. `isPublic` is false for a status whose posts are kept off the public site. The project is looked up by slug in the active workspace (override with the `X-Veerify-Organization` header when using an API key). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listProjectStatuses
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Project slug"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Array of statuses (id, name, value, color, description, sortOrder, isDefault)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to the project" }
 *       404: { description: "Project not found in the active workspace" }
 */
import { createSuccessResponse } from '~/server/utils/response'
import { listProjectStatuses, requireProjectStatusAccess } from '~/server/utils/project-statuses'

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectStatusAccess(event)
  return createSuccessResponse(await listProjectStatuses(project))
})
