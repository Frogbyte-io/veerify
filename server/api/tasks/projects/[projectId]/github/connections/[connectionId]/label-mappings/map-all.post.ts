/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}/label-mappings/map-all:
 *   post:
 *     tags: [Tasks]
 *     summary: Map all GitHub labels by name
 *     description: >
 *       Maps every unmapped GitHub label of the connected repository that is not reserved (`type:*`, `priority:*`,
 *       routing labels) to the project's Tasks label of the same name (ignoring case), creating missing ones with
 *       GitHub's colour. Skipped and counted: labels whose Tasks label is already mapped to another GitHub label here,
 *       and labels the project has no room for (200 labels). Existing linked issues are read again and end with the
 *       union. Project admins only; the Tasks tool must be on. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: mapAllTaskGithubLabels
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
 *       200: { description: "{ mapped, created, skipped }" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: Project or connection not found }
 *       409: { description: The GitHub account was disconnected or suspended }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { mapAllByName } from '~/server/services/github/labels'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const config = requireGithubApp()
  return createSuccessResponse(
    await mapAllByName(config, project, session.user.id, getRouterParam(event, 'connectionId') ?? '')
  )
})
