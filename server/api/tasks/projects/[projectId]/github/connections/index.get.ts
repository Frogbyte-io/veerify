/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections:
 *   get:
 *     tags: [Tasks]
 *     summary: List the project's GitHub repositories
 *     description: >
 *       The repositories connected to the project, in connection order: label filter, whether it is the
 *       repository's default project (or another project is), and whether access was lost on GitHub. `canManage` is
 *       true for project admins. Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskGithubConnections
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "canManage, connections[] ({ id, repoId, repoFullName, labelFilter, isDefault, defaultElsewhere, accessLost, autoImport, autoImportScope, visibility, contentShared, syncDirection, defaultType, defaultPriority })" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { listConnections } from '~/server/services/github/repos'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project, canManage } = await requireTasksAccess(event)
  requireGithubApp()
  return createSuccessResponse({ canManage, connections: await listConnections(project.id) })
})
