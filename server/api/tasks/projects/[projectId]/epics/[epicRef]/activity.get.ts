/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}/activity:
 *   get:
 *     tags: [Tasks]
 *     summary: Epic activity
 *     description: >
 *       Who changed what on the epic, newest first (at most 200). Kinds: created, title, description, status,
 *       target_date, lead, area, parent, comment_deleted; `data` holds from / to (area and parent also the name they had).
 *       Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listEpicActivity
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
 *       200: { description: "Array of activity rows: id, kind, data, actor (id, name), createdAt" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or epic not found" }
 */
import { listEpicActivity } from '~/server/services/tasks/epic-comments'
import { loadRouteEpic } from '~/server/utils/epic-route'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { epic } = await loadRouteEpic(event)
  return createSuccessResponse(await listEpicActivity(epic.id))
})
