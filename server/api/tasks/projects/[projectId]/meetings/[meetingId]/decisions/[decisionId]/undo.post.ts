/**
 * @openapi
 * /api/tasks/projects/{projectId}/meetings/{meetingId}/decisions/{decisionId}/undo:
 *   post:
 *     tags: [Tasks]
 *     summary: Undo a meeting decision
 *     description: >
 *       Undoes a decision of an open meeting (Stage 12H): writes back what each task held before, but only for tasks
 *       unchanged since (the others are listed in `failed` and left as they are); a task created during the meeting
 *       is deleted (restorable for 24 hours); a note is just marked undone. Any project member, with the Tasks tool
 *       on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: undoTaskMeetingDecision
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
 *       - in: path
 *         name: decisionId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ decision, failed, meeting, tasks, people, suggestedOwners }`" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, meeting or decision not found" }
 *       409: { description: "The meeting has ended, the decision was undone already, or no task could be reverted" }
 */
import { getRouterParam } from 'h3'
import { undoMeetingDecision } from '~/server/services/tasks/meetings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const { decision, failed, view } = await undoMeetingDecision(
    project,
    getRouterParam(event, 'meetingId') ?? '',
    getRouterParam(event, 'decisionId') ?? '',
    { id: session.user.id, name: session.user.name }
  )
  return createSuccessResponse({ decision, failed, ...view })
})
