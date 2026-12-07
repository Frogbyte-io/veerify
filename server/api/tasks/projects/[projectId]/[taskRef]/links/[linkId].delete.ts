/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/links/{linkId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Remove a task link
 *     description: >
 *       Removes an external link from the task. Project tasks: any project member, with the Tasks tool on. With
 *       `projectId` = `personal`: the caller's own personal task (`ME-n`) only; project membership and the Tasks
 *       setting do not apply. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer
 *       vfy_usr_...`).
 *     operationId: removeTaskLink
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
 *       - in: path
 *         name: linkId
 *         required: true
 *         schema: { type: string, description: "Link id" }
 *     responses:
 *       200: { description: "Removed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project, task or link not found" }
 */
import { removeTaskLink } from '~/server/services/tasks/links'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { space, task } = await loadSpaceRouteTask(event)
  const linkId = getRouterParam(event, 'linkId') ?? ''
  await removeTaskLink(space, task.id, linkId)
  await publishTasksChanged(space)
  return createSuccessResponse({ id: linkId })
})
