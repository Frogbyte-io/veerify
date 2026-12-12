/**
 * @openapi
 * /api/tasks/projects/{projectId}/meetings/{meetingId}/end:
 *   post:
 *     tags: [Tasks]
 *     summary: End the meeting
 *     description: >
 *       Ends the meeting (Stage 12H) and posts its recap to the project's Discord webhooks that take
 *       `meeting_recap`. The meeting and its recap stay in the history. Ending again changes nothing and sends
 *       nothing (`ended: false`). Any project member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: endTaskMeeting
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
 *       200: { description: "`{ ended, meeting, tasks, people, suggestedOwners }`" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project or meeting not found }
 */
import { getRouterParam } from 'h3'
import { endMeeting } from '~/server/services/tasks/meetings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const { view, ended } = await endMeeting(project, getRouterParam(event, 'meetingId') ?? '')
  return createSuccessResponse({ ended, ...view })
})
