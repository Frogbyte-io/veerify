/**
 * @openapi
 * /api/workspace/github/install:
 *   post:
 *     tags: [GitHub]
 *     summary: Start installing the GitHub App
 *     description: >
 *       Starts connecting a GitHub account or organization to the workspace `organizationId` (the one the page
 *       shows, not the session's active workspace; the whole flow stays bound to it): returns the GitHub page that
 *       installs the Veerify GitHub App and sets a short-lived cookie for the rest of the flow (GitHub's Setup URL
 *       and an OAuth check that the signed-in user can access the installation). Open `url` in the same browser.
 *       Workspace owners and admins only, signed in with a browser session (403 for personal API keys).
 *     operationId: startWorkspaceGithubInstall
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [organizationId]
 *             properties:
 *               organizationId: { type: string }
 *     responses:
 *       200: { description: "{ url }: the GitHub install page" }
 *       400: { description: Missing organizationId }
 *       401: { description: Not authenticated }
 *       403: { description: "Not an owner or admin of that workspace, an API key, or a cross-site request" }
 *       503: { description: GitHub is not set up on this server }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { writeInstallCookie } from '~/server/services/github/install-cookie'
import { startInstall } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({ organizationId: z.string().min(1).max(200) })

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  requireSameOrigin(event)
  const { organizationId } = await validateBody(event, bodySchema)
  const config = requireGithubApp()
  const { state, url } = await startInstall(config, session.user.id, organizationId)
  writeInstallCookie(event, state)
  return createSuccessResponse({ url })
})
