/**
 * @openapi
 * /api/tasks/workspace-project:
 *   get:
 *     tags: [Tasks]
 *     summary: No project of the active workspace
 *     description: >
 *       Team tasks that fit no project live in the workspace's "No project": a hidden project every member of the
 *       workspace can open, with its own task key, that is never listed among the workspace's projects. Answers its
 *       id, name and key, or `null` when nobody has used it yet (`POST` creates it). Use its id with the project task
 *       routes (`/api/tasks/projects/{projectId}/...`). Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getWorkspaceTaskProject
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "`{ id, name, key, organizationId }` or null" }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { getWorkspaceProject, workspaceProjectDto } from '~/server/services/tasks/workspace-project'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { organizationId } = await requireAuthWithOrganization(event)
  const found = await getWorkspaceProject(organizationId)
  return createSuccessResponse(found ? await workspaceProjectDto(found) : null)
})
