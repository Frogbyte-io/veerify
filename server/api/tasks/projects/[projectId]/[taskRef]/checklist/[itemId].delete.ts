/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/checklist/{itemId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Remove a checklist item
 *     description: >
 *       Removes an item from the task's checklist. Recorded in the task's activity. Project tasks: any project member, with the
 *       Tasks tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: removeTaskChecklistItem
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
 *         name: itemId
 *         required: true
 *         schema: { type: string, description: "Checklist item id" }
 *     responses:
 *       200: { description: "Removed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project, task or item not found" }
 */
import { removeChecklistItem } from '~/server/services/tasks/checklist'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, space, task } = await loadSpaceRouteTask(event)
  const itemId = getRouterParam(event, 'itemId') ?? ''
  await removeChecklistItem(space, task.id, itemId, session.user.id)
  await publishTasksChanged(space)
  return createSuccessResponse({ id: itemId })
})
