/**
 * @openapi
 * /api/projects/{slug}/github:
 *   put:
 *     tags: [Projects]
 *     summary: Connect or update GitHub integration (retired)
 *     description: >
 *       Retired in Stage 07C2: the old per-project GitHub integration is read-only until it is removed. It keeps
 *       syncing the issues it already linked, but it can no longer be connected, pointed at another repository or set
 *       to create issues. Connect a repository through the GitHub App instead (Feedback settings → GitHub). Project
 *       admins only (organization owners and admins count as project admins); always 410 for them. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateProjectGithubIntegration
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
      'The old GitHub integration can no longer be changed. Connect a repository through the GitHub App in Feedback settings → GitHub.'
    ),
  })
})
