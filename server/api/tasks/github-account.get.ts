/**
 * @openapi
 * /api/tasks/github-account:
 *   get:
 *     tags: [Tasks]
 *     summary: Whether to ask the caller to connect GitHub
 *     description: >
 *       For the Tasks page's "Connect GitHub" prompt: whether GitHub sign-in is available on this server, whether the
 *       caller has a GitHub account connected, and how many repositories are connected to Tasks in the projects of the
 *       active workspace they can open (Tasks on). Issues assigned to someone on GitHub reach their tasks only once their
 *       GitHub account is connected. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskGithubAccount
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "`{ available, linked, connectedRepositories }`" }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { taskGithubAccountState } from '~/server/services/github/link-catchup'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  return createSuccessResponse(await taskGithubAccountState(organizationId, session.user.id))
})
