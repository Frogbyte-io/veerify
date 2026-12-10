/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}/labels:
 *   get:
 *     tags: [Tasks]
 *     summary: GitHub labels of a connected repository and their mapping
 *     description: >
 *       The repository's labels as GitHub lists them now (up to 200), each with the Tasks label it is mapped to and, for
 *       labels that cannot be mapped, why: `type` / `priority` (they set the task type and priority) or `routing` /
 *       `routing_other` (the routing label of this connection or of another project). Only mapped labels sync between
 *       issues and tasks, both ways. Stored GitHub names are refreshed, and mappings of labels GitHub no longer has are
 *       dropped. Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskGithubConnectionLabels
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
 *       200: { description: "labels[] ({ githubLabelId, name, color, description, reserved, mapping { labelId, labelName, labelColor } | null }), complete (false past 200 labels)" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project or connection not found }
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
