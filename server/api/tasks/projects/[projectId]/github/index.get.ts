/**
 * @openapi
 * /api/tasks/projects/{projectId}/github:
 *   get:
 *     tags: [Tasks]
 *     summary: Get the project's GitHub status
 *     description: >
 *       Whether the GitHub App is set up on this server and which GitHub accounts the project's workspace has
 *       connected (account login and type, suspended). Workspace admins manage them in Workspace settings → GitHub.
 *       Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskGithubStatus
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "configured, accounts[] ({ login, type, suspended })" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project not found }
 */
import { readGithubAppConfig } from '~/server/services/github/config'
import { listInstallations } from '~/server/services/github/installations'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const config = readGithubAppConfig()
  const installations = await listInstallations(project.organizationId, config)
  return createSuccessResponse({
    configured: Boolean(config),
    accounts: installations.map((item) => ({
      login: item.accountLogin,
      type: item.accountType,
      suspended: item.suspended,
    })),
  })
})
