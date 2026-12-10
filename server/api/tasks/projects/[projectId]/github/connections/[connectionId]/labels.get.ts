/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}/labels:
 *   get:
 *     tags: [Tasks]
 *     summary: List a connected repository's GitHub labels and their mapping
 *     description: >
 *       The repository's GitHub labels (read from GitHub with the installation's token), each with the Tasks label it
 *       is mapped to (`taskLabelId`) and, for labels that cannot be mapped, why (`reserved`: `type`, `priority`,
 *       `routing` for this connection's routing label, `routing_elsewhere` for another project's). Listing also stores
 *       label names GitHub changed and drops mappings of labels GitHub deleted. `complete` is false when the repository
 *       has more labels than Veerify lists (1,000). Project members; the Tasks tool must be on, and a private
 *       repository's sharing must be confirmed. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskGithubLabels
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: connectionId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ connectionId, repoFullName, complete, labels[] ({ id, name, color, description, reserved, taskLabelId, pending: mapped but not yet confirmed on GitHub, so not syncing }), mappedOutsideListing[] (Tasks label ids mapped to GitHub labels not listed) }" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the project, or Tasks is off" }
 *       404: { description: Project or connection not found }
 *       409: { description: "The app cannot reach the repository, or its sharing is not confirmed" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { listLabelMappings } from '~/server/services/github/labels'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const config = requireGithubApp()
  return createSuccessResponse(await listLabelMappings(config, project, getRouterParam(event, 'connectionId') ?? ''))
})
