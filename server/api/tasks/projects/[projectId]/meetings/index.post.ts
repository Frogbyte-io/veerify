/**
 * @openapi
 * /api/tasks/projects/{projectId}/meetings:
 *   post:
 *     tags: [Tasks]
 *     summary: Start the meeting
 *     description: >
 *       Starts the project's meeting (Stage 12H) with its agenda frozen: `wins` (task ids done since the last
 *       meeting), `stuck` (`{ taskId, reasons }`: overdue, slow), `unowned` (To do with nobody on it) and `new`
 *       (created since). When a meeting is already open it is returned instead (`resumed: true`), so several people
 *       can run it together. Returns `{ meeting, tasks, people, suggestedOwners, resumed }`. Record decisions with
 *       `POST …/meetings/{meetingId}/decisions`. Any project member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: startTaskMeeting
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The open meeting }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 */
import { startMeeting } from '~/server/services/tasks/meetings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const { view, resumed } = await startMeeting(project, { id: session.user.id, name: session.user.name })
  return createSuccessResponse({ ...view, resumed })
})
