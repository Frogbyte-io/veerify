/**
 * @openapi
 * /api/tasks/projects/{projectId}/github:
 *   get:
 *     tags: [Tasks]
 *     summary: Get the project's GitHub setup
 *     description: >
 *       Whether the GitHub App is set up on this server, and the GitHub App installations linked to the project's
 *       workspace (account, type, repository selection, suspended, a link to the installation's settings on GitHub).
 *       `canManageInstallations` is true for workspace owners and admins signed in with a browser session. Any
 *       project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskGithubSetup
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "configured, appSlug, canManageInstallations, installations[]" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project not found }
 */
import { readGithubAppConfig } from '~/server/services/github/config'
import { listInstallations } from '~/server/services/github/installations'
import { isCredentialPrincipal } from '~/server/utils/auth-middleware'
import { getOrganizationRole, isOrganizationAdminRole } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const config = readGithubAppConfig()
  const role = await getOrganizationRole(project.organizationId, session.user.id)
  return createSuccessResponse({
    configured: Boolean(config),
    appSlug: config?.slug ?? null,
    canManageInstallations: isOrganizationAdminRole(role) && !isCredentialPrincipal(session),
    installations: await listInstallations(project.organizationId, config),
  })
})
