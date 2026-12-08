/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Disconnect a GitHub repository from the project
 *     description: >
 *       Removes the connection. When it was the repository's default, the oldest remaining connection of the
 *       repository that still has access becomes the default (the oldest one, if none has). Project admins only; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskGithubConnection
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
 *       200: { description: Disconnected }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: Project or connection not found }
 *       409: { description: The GitHub account was disconnected from the workspace }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { disconnectRepository } from '~/server/services/github/repos'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  requireGithubApp()
  await disconnectRepository(project, session.user.id, getRouterParam(event, 'connectionId') ?? '')
  return createSuccessResponse({ disconnected: true })
})
