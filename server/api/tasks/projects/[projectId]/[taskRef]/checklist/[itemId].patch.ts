/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/checklist/{itemId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Edit or tick a checklist item
 *     description: >
 *       Changes an item's text and / or ticks or unticks it. Recorded in the task's activity. Project tasks: any project member, with the
 *       Tasks tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskChecklistItem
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
 *             properties:
 *               text: { type: string, minLength: 1, maxLength: 500 }
 *               done: { type: boolean }
 *     responses:
 *       200: { description: "The item: id, text, done, position, doneByUserId, doneAt, createdByUserId, createdAt" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project, task or item not found" }
 */
import { updateChecklistItem } from '~/server/services/tasks/checklist'
import { createSuccessResponse } from '~/server/utils/response'
import { updateChecklistItemSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, space, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, updateChecklistItemSchema)
  const item = await updateChecklistItem(space, task.id, getRouterParam(event, 'itemId') ?? '', session.user.id, body)
  await publishTasksChanged(space)
  return createSuccessResponse(item)
})
