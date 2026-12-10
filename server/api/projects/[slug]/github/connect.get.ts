/**
 * @openapi
 * /api/projects/{slug}/github/connect:
 *   get:
 *     tags: [Projects]
 *     summary: Start GitHub OAuth (retired)
 *     description: >
 *       Retired in Stage 07C2: the old per-project GitHub integration is read-only and can no longer be connected.
 *       Connect a repository through the GitHub App instead (Feedback settings → GitHub). Project admins only
 *       (organization owners and admins count as project admins); always 410 for them. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: startProjectGithubOAuth
 *     deprecated: true
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Project slug"
 *         schema: { type: string }
 *     responses:
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project not found in the active workspace" }
 *       410: { description: "Retired: use the GitHub App (`OLD_GITHUB_INTEGRATION_READ_ONLY`)" }
 */
import { createErrorResponse } from '~/server/utils/response'
import { requireProjectCategoryAccess } from '~/server/utils/project-categories'

export default defineEventHandler(async (event) => {
  await requireProjectCategoryAccess(event, { admin: true })
  throw createError({
    statusCode: 410,
    statusMessage: 'Gone',
    data: createErrorResponse(
      'OLD_GITHUB_INTEGRATION_READ_ONLY',
      'The old GitHub integration can no longer be connected. Connect a repository through the GitHub App in Feedback settings → GitHub.'
    ),
  })
})
