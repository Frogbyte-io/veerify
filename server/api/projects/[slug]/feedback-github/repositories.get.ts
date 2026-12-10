/**
 * @openapi
 * /api/projects/{slug}/feedback-github/repositories:
 *   get:
 *     tags: [Feedback]
 *     summary: Repositories feedback issues could go to
 *     description: >
 *       The repositories the workspace's GitHub accounts give the Veerify app access to, with whether each is connected
 *       to this project already (Stage 07C2, Feedback settings → GitHub). The listing is capped at 1,000 repositories per
 *       installation: repositories past that are not listed. Works with Tasks off. Project admins only.
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listFeedbackGithubRepositories
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "repositories[] ({ repoId, fullName, private, visibility, accountLogin, connected })" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin }
 *       404: { description: Project not found }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { listAvailableRepositories } from '~/server/services/github/repos'
import { createSuccessResponse } from '~/server/utils/response'
import { requireProjectCategoryAccess } from '~/server/utils/project-categories'

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectCategoryAccess(event, { admin: true })
  const config = requireGithubApp()
  return createSuccessResponse({ repositories: await listAvailableRepositories(config, project) })
})
