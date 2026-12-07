/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/links:
 *   get:
 *     tags: [Tasks]
 *     summary: List task links
 *     description: >
 *       External links on the task (URLs such as a PR or a document). Project tasks: any project member, with the
 *       Tasks tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only; project
 *       membership and the Tasks setting do not apply. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskLinks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *     responses:
 *       200: { description: "Array of links: id, kind, url, title, createdByUserId, createdAt" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project or task not found" }
 */
import { listTaskLinks } from '~/server/services/tasks/links'
import { createSuccessResponse } from '~/server/utils/response'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { space, task } = await loadSpaceRouteTask(event)
  return createSuccessResponse(await listTaskLinks(space, task.id))
})
