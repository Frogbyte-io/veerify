/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/install:
 *   post:
 *     tags: [Tasks]
 *     summary: Start installing the GitHub App
 *     description: >
 *       Starts connecting a GitHub account or organization to the project's workspace: returns the GitHub page that
 *       installs the Veerify GitHub App and sets a short-lived cookie for the rest of the flow (GitHub's Setup URL
 *       and an OAuth check that the signed-in user can access the installation). Open `url` in the same browser.
 *       Workspace owners and admins only, signed in with a browser session (403 for personal API keys); the Tasks
 *       tool must be on.
 *     operationId: startTaskGithubInstall
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ url }: the GitHub install page" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a workspace owner or admin, an API key, a cross-site request, or Tasks is off }
 *       404: { description: Project not found }
 *       503: { description: GitHub is not set up on this server }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { writeInstallCookie } from '~/server/services/github/install-cookie'
import { newInstallState } from '~/server/services/github/install-state'
import { installPageUrl } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { requireOrganizationAdmin } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  await requireInteractiveSession(event)
  requireSameOrigin(event)
  const { session, project } = await requireTasksAccess(event)
  await requireOrganizationAdmin(project.organizationId, session.user.id)
  const config = requireGithubApp()
  const state = newInstallState({ userId: session.user.id, organizationId: project.organizationId })
  writeInstallCookie(event, state)
  return createSuccessResponse({ url: installPageUrl(config, state.nonce) })
})
