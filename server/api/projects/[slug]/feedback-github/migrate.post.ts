/**
 * @openapi
 * /api/projects/{slug}/feedback-github/migrate:
 *   post:
 *     tags: [Feedback]
 *     summary: Move the project from the old GitHub integration to the GitHub App
 *     description: >
 *       Moves the project's old GitHub integration onto the GitHub App (Stage 07C2): its repository is connected (when
 *       one of the workspace's GitHub accounts reaches it), feedback is filed "GitHub issue only" with the old
 *       auto-create choice, the old feedback ↔ issue links move over, and the old integration stops creating issues and
 *       forgets its stored token. Safe to repeat. Answers what happened, with the reason when it could not move.
 *       Project admins only. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: migrateFeedbackGithubLegacy
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ projectId, repository, status, reason, linked, missing }" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin }
 *       404: { description: "Project not found, or it has no old GitHub integration" }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { migrateLegacyGithubIntegration } from '~/server/services/github/legacy-migration'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireProjectCategoryAccess } from '~/server/utils/project-categories'

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectCategoryAccess(event, { admin: true })
  const config = requireGithubApp()
  const result = await migrateLegacyGithubIntegration(config, project.id)
  if (!result) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'This project has no old GitHub integration'),
    })
  }
  return createSuccessResponse(result)
})
