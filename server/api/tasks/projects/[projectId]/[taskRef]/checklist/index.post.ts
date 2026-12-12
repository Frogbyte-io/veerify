/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/checklist:
 *   post:
 *     tags: [Tasks]
 *     summary: Add a checklist item
 *     description: >
 *       Adds an item to the task's checklist, at the end, or after `afterItemId` (null puts it first). A checklist
 *       holds at most 100 items. Recorded in the task's activity. Project tasks: any project member, with the
 *       Tasks tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: addTaskChecklistItem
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string, minLength: 1, maxLength: 500, description: "One line; spaces are collapsed" }
 *               done: { type: boolean, default: false }
 *               afterItemId: { type: string, nullable: true, description: "Insert after this item; null = first" }
 *     responses:
 *       201: { description: "Item added: id, text, done, position, doneByUserId, doneAt, createdByUserId, createdAt" }
 *       400: { description: "Validation failed, unknown afterItemId, or the checklist is full (CHECKLIST_FULL)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project or task not found" }
 */
import { addChecklistItem } from '~/server/services/tasks/checklist'
import { createSuccessResponse } from '~/server/utils/response'
import { addChecklistItemSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, space, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, addChecklistItemSchema)
  const item = await addChecklistItem(space, task.id, session.user.id, body)
  await publishTasksChanged(space)
  setResponseStatus(event, 201)
  return createSuccessResponse(item)
})
