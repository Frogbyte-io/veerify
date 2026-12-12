/**
 * @openapi
 * /api/tasks/projects/{projectId}/meetings/{meetingId}:
 *   get:
 *     tags: [Tasks]
 *     summary: Get a meeting
 *     description: >
 *       One meeting (Stage 12H) with its agenda, decisions, progress (`decided` / `total` cards) and recap, the
 *       agenda's tasks as they are now, the people who can be assigned and `suggestedOwners` (task id → user id, who
 *       worked on that epic or type lately). Any project member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskMeeting
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: meetingId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The meeting }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project or meeting not found }
 */
import { getRouterParam } from 'h3'
import { getMeetingView } from '~/server/services/tasks/meetings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  return createSuccessResponse(await getMeetingView(project, getRouterParam(event, 'meetingId') ?? ''))
})
