/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}/map:
 *   get:
 *     tags: [Tasks]
 *     summary: Epic map
 *     description: >
 *       What the Map layout draws for an epic: the live tasks of the epic and of its child epics (every status, up to
 *       300; `truncated` when there are more), the linked tasks outside it that the caller can open (`external`), and
 *       the dependencies between them (`edges`: `to` needs `from`). Each task: id, key, title, status, readiness,
 *       projectId, epicId, area (effective), assignees. Any project member; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskEpicMap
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
 *       200: { description: "`{ epic, areas, tasks, external, edges: [{ from, to }], truncated }` (task ids in edges)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or epic not found" }
 */
import { getEpic } from '~/server/services/tasks/epics'
import { epicMap } from '~/server/services/tasks/map'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const epic = await getEpic(project.id, getRouterParam(event, 'epicRef') ?? '')
  if (!epic) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Epic not found'),
    })
  }
  return createSuccessResponse(await epicMap(project.id, epic, session.user.id))
})
