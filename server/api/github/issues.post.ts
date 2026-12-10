/**
 * The old per-project GitHub integration's "Create GitHub issue" action, retired in Stage 07C2: the old integration is
 * read-only until 07D removes it (it keeps syncing the issues it linked; new issues are filed through the GitHub App).
 *
 * @openapi
 * /api/github/issues:
 *   post:
 *     tags: [GitHub]
 *     summary: Create GitHub issue from feedback (retired)
 *     description: >
 *       Retired: the old per-project GitHub integration no longer creates issues. File feedback on GitHub through the
 *       GitHub App instead (Feedback settings → GitHub, then `POST /api/feedback/{id}/github-issue`). Always answers
 *       410 for a signed-in caller. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createGitHubIssue
 *     deprecated: true
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       401: { description: Not authenticated }
 *       410: { description: "Retired: file issues through the GitHub App (`OLD_GITHUB_INTEGRATION_READ_ONLY`)" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createErrorResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  throw createError({
    statusCode: 410,
    statusMessage: 'Gone',
    data: createErrorResponse(
      'OLD_GITHUB_INTEGRATION_READ_ONLY',
      'The old GitHub integration no longer creates issues. Set up the GitHub App in Feedback settings → GitHub.'
    ),
  })
})
