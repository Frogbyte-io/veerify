/**
 * @openapi
 * /api/workspace/github/legacy:
 *   get:
 *     tags: [GitHub]
 *     summary: Projects still on the old GitHub integration
 *     description: >
 *       The workspace's projects with the old per-project GitHub integration and where their move to the GitHub App
 *       stands (Stage 07C2): `migrated` (with how many feedback ↔ issue links moved and how many did not: the issue is
 *       gone, was in another repository, is a pull request or is linked to another post), `not_migrated` with the
 *       reason (`no_installation`, `repo_not_reachable`, `github_unavailable`, `one_way_repository`; null when the old
 *       integration changed during the move), or `not_tried`. Workspace owners and admins of `organizationId`. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getWorkspaceGithubLegacyReport
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "projects[] ({ projectId, projectName, repository, status, reason, linked, missing, at })" }
 *       400: { description: Missing organizationId }
 *       401: { description: Not authenticated }
 *       403: { description: Not an owner or admin of that workspace }
 */
import { legacyReport } from '~/server/services/github/legacy-migration'
import { requireGithubWorkspace } from '~/server/services/github/workspace-access'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const organizationId = await requireGithubWorkspace(event, session)
  return createSuccessResponse({ projects: await legacyReport(organizationId) })
})
