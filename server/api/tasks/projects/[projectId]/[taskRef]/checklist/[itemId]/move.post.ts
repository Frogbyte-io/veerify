/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/checklist/{itemId}/move:
 *   post:
 *     tags: [Tasks]
 *     summary: Reorder a checklist item
 *     description: >
 *       Puts the item right after `afterItemId`, or first with null. Not recorded in the activity. Project tasks: any project member, with the
 *       Tasks tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: moveTaskChecklistItem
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [afterItemId]
 *             properties:
 *               afterItemId: { type: string, nullable: true, description: "The item it goes after; null = first" }
 *     responses:
 *       200: { description: "The item with its new position: id, text, done, position, doneByUserId, doneAt, createdByUserId, createdAt" }
 *       400: { description: "Validation failed or unknown afterItemId" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project, task or item not found" }
 */
import { moveChecklistItem } from '~/server/services/tasks/checklist'
import { createSuccessResponse } from '~/server/utils/response'
import { moveChecklistItemSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { space, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, moveChecklistItemSchema)
  const item = await moveChecklistItem(space, task.id, getRouterParam(event, 'itemId') ?? '', body.afterItemId)
  await publishTasksChanged(space)
  return createSuccessResponse(item)
})
