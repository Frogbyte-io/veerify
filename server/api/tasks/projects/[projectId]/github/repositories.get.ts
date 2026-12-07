/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/repositories:
 *   get:
 *     tags: [Tasks]
 *     summary: List repositories the project can connect
 *     description: >
 *       The GitHub repositories the GitHub accounts connected to the project's workspace give access to, read from
 *       GitHub with each installation's token (suspended installations are left out), each marked `connected` when
 *       it is already connected to this project. Project admins only; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskGithubRepositories
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "repositories[] ({ repoId, fullName, private, accountLogin, connected })" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: Project not found }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { listAvailableRepositories } from '~/server/services/github/repos'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event, { admin: true })
  const config = requireGithubApp()
  return createSuccessResponse({ repositories: await listAvailableRepositories(config, project) })
})
