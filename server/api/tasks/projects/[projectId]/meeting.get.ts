/**
 * @openapi
 * /api/tasks/projects/{projectId}/meeting:
 *   get:
 *     tags: [Tasks]
 *     summary: Weekly meeting summary
 *     description: >
 *       The project's weekly meeting (Stage 12H): `settings` (`name`, `weekday` 0 = Sunday, `time` HH:MM,
 *       `timeZone`, `configured` false while the defaults apply), `nextAt`, `since` (where "since last meeting"
 *       starts), `last` and `open` meetings, and `counts` per step (`wins`, `stuck`, `unowned`, `new`, `cards`).
 *       With `agenda=1` also the live agenda (`agenda`, `tasks`, `people`): a preview, since starting a meeting
 *       freezes its own. Any project member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskMeetingSummary
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: agenda
 *         required: false
 *         schema: { type: string, enum: ['1'] }
 *         description: "1: include the live agenda with its tasks"
 *     responses:
 *       200: { description: "The meeting summary; `enabled` is false when the workspace hid the meeting (Workspace settings)" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 */
import { getQuery } from 'h3'
import { meetingAgendaPreview, meetingSummary } from '~/server/services/tasks/meetings'
import { loadTaskPlanningTools } from '~/server/services/tasks/planning-tools'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const preview = getQuery(event).agenda === '1'
  const [summary, tools] = await Promise.all([
    preview ? meetingAgendaPreview(project) : meetingSummary(project),
    loadTaskPlanningTools(project.organizationId),
  ])
  return createSuccessResponse({ ...summary, enabled: tools.meeting })
})
