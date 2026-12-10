/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}/label-mappings/map-all:
 *   post:
 *     tags: [Tasks]
 *     summary: Map all GitHub labels by name
 *     description: >
 *       Maps every unmapped GitHub label of the connected repository that is not reserved (type, priority, routing) to
 *       the project's Tasks label of the same name (ignoring case), creating missing ones with GitHub's colour. Skipped
 *       and reported: a Tasks label already mapped to another GitHub label of the repository (`label_mapped_elsewhere`),
 *       labels past the project's label cap (`label_limit`), labels GitHub renamed into a reserved one
 *       (`reserved`) or deleted (`label_gone`) meanwhile. The mappings are written in one transaction; right after it, GitHub is asked for the labels again
 *       and those now reserved are unmapped in a second step (502, with the new mappings removed, when GitHub cannot be
 *       asked). Project admins only; the Tasks tool
 *       must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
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
 *       200: { description: "{ mapped, created, complete, skipped[] ({ name, reason }); complete is false when GitHub has more labels than Veerify reads (1,000) and the rest were not mapped" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: Project or connection not found }
 *       409: { description: "The repository cannot be reached or its sharing is not confirmed" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { mapAllByName } from '~/server/services/github/labels'
import { kickSyncOps } from '~/server/services/github/sync-kick'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const config = requireGithubApp()
  const result = await mapAllByName(config, project, session.user.id, getRouterParam(event, 'connectionId') ?? '')
  kickSyncOps()
  return createSuccessResponse(result)
})
