/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/links:
 *   post:
 *     tags: [Tasks]
 *     summary: Add a link to a task
 *     description: >
 *       Adds an external link (an http or https URL) to the task. Project tasks: any project member, with the Tasks
 *       tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only; project membership and
 *       the Tasks setting do not apply. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: addTaskLink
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
 *             required: [url]
 *             properties:
 *               kind: { type: string, enum: [url], default: url }
 *               url: { type: string, maxLength: 2000, description: "http or https" }
 *               title: { type: string, maxLength: 200 }
 *     responses:
 *       201: { description: "Link added: id, kind, url, title, createdByUserId, createdAt" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project or task not found" }
 */
import { addTaskLink } from '~/server/services/tasks/links'
import { createSuccessResponse } from '~/server/utils/response'
import { addTaskLinkSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, space, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, addTaskLinkSchema)
  const link = await addTaskLink(space, task.id, session.user.id, body)
  await publishTasksChanged(space)
  setResponseStatus(event, 201)
  return createSuccessResponse(link)
})
