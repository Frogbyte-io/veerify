/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/checklist:
 *   get:
 *     tags: [Tasks]
 *     summary: List a task's checklist
 *     description: >
 *       The task's checklist items in order (Stage 12B). Checklists stay in Veerify: they are never synced to GitHub.
 *       Project tasks: any project member, with the
 *       Tasks tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskChecklist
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
 *       200: { description: "Array of items: id, text, done, position, doneByUserId, doneAt, createdByUserId, createdAt" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project or task not found" }
 */
import { listChecklistItems } from '~/server/services/tasks/checklist'
import { createSuccessResponse } from '~/server/utils/response'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { space, task } = await loadSpaceRouteTask(event)
  return createSuccessResponse(await listChecklistItems(space, task.id))
})
