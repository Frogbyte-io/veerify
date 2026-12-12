/**
 * @openapi
 * /api/tasks/projects/{projectId}/meetings:
 *   get:
 *     tags: [Tasks]
 *     summary: Meeting history
 *     description: >
 *       The project's meetings, newest first (Stage 12H), each with its decisions and recap (`groups` of lines per
 *       person, `wins`, `decisions`, `minutes`). `nextBefore` pages back (pass it as `before`). Any project member,
 *       with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskMeetings
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: before
 *         required: false
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: limit
 *         required: false
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
 *     responses:
 *       200: { description: "`{ meetings, nextBefore }`" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 */
import { getQuery } from 'h3'
import { listMeetings } from '~/server/services/tasks/meetings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const query = getQuery(event)
  const before =
    typeof query.before === 'string' && !Number.isNaN(Date.parse(query.before)) ? new Date(query.before) : undefined
  const limit = Number.parseInt(String(query.limit ?? ''), 10)
  return createSuccessResponse(
    await listMeetings(project, { before, limit: Number.isFinite(limit) ? limit : undefined })
  )
})
