/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/installations/{installationId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Disconnect a GitHub installation
 *     description: >
 *       Removes a GitHub App installation from the project's workspace. The App stays installed on GitHub; uninstall
 *       it from the installation's settings page on GitHub. `installationId` is the Veerify id from GET
 *       /api/tasks/projects/{projectId}/github. Workspace owners and admins only, signed in with a browser session
 *       (403 for personal API keys); the Tasks tool must be on.
 *     operationId: deleteTaskGithubInstallation
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: installationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Disconnected }
 *       401: { description: Not authenticated }
 *       403: { description: Not a workspace owner or admin, an API key, or Tasks is off }
 *       404: { description: Project or installation not found in this workspace }
 */
import { unlinkInstallation } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireOrganizationAdmin } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  await requireInteractiveSession(event)
  const { session, project } = await requireTasksAccess(event)
  await requireOrganizationAdmin(project.organizationId, session.user.id)
  await unlinkInstallation(project.organizationId, getRouterParam(event, 'installationId') ?? '')
  return createSuccessResponse({ disconnected: true })
})
