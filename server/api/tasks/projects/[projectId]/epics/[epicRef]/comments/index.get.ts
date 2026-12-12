/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}/comments:
 *   get:
 *     tags: [Tasks]
 *     summary: List epic comments
 *     description: >
 *       The epic's comments, oldest first. `kind` is `comment` (written by someone; mentions in `body` are
 *       `@[Name](user:<id>)`) or `recap` (the decisions a meeting took about the epic's tasks, with `meetingId`).
 *       Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listEpicComments
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: epicRef
 *         required: true
 *         schema: { type: string, description: "Epic id or key, e.g. VEER-E12" }
 *     responses:
 *       200: { description: "Array of comments. Comment: id, epicId, kind (comment, recap), meetingId, author (id, name, image), body, createdAt, updatedAt" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or epic not found" }
 */
import { listEpicComments } from '~/server/services/tasks/epic-comments'
import { loadRouteEpic } from '~/server/utils/epic-route'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { epic } = await loadRouteEpic(event)
  return createSuccessResponse(await listEpicComments(epic.id))
})
