/**
 * @openapi
 * /api/tasks/workspace-project:
 *   post:
 *     tags: [Tasks]
 *     summary: Create No project of the active workspace
 *     description: >
 *       Returns the active workspace's "No project" (team tasks that fit no project), creating it on first use with
 *       its own task key (`TEAM`, or the next free one). Idempotent. Any member of the workspace may call it. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: ensureWorkspaceTaskProject
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "`{ id, name, key, organizationId }`" }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { ensureWorkspaceProject, workspaceProjectDto } from '~/server/services/tasks/workspace-project'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  return createSuccessResponse(await workspaceProjectDto(await ensureWorkspaceProject(organizationId, session.user.id)))
})
