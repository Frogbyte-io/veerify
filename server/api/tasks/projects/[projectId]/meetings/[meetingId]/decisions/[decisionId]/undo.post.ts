/**
 * @openapi
 * /api/tasks/projects/{projectId}/meetings/{meetingId}/decisions/{decisionId}/undo:
 *   post:
 *     tags: [Tasks]
 *     summary: Undo a meeting decision
 *     description: >
 *       Undoes a decision of an open meeting (Stage 12H): writes back what each task held before, but only for tasks
 *       unchanged since (the others are listed in `failed` and left as they are); a task created during the meeting
 *       is deleted (restorable for 24 hours) unless it changed since; a note is just marked undone. With `taskId`
 *       only that task's part is undone (one card of a board sort). Any project member, with the Tasks tool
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
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               taskId: { type: string }
 *     responses:
 *       200: { description: "`{ decision, failed, meeting, tasks, people, suggestedOwners }`" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, meeting or decision not found" }
 *       409: { description: "The meeting has ended, the decision was undone already, or no task could be reverted" }
 */
import { createError, getRouterParam, readBody } from 'h3'
import { undoMeetingDecision } from '~/server/services/tasks/meetings'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { taskMeetingUndoSchema } from '~/server/utils/task-input'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const raw = await readBody(event).catch(() => null)
  const parsed = taskMeetingUndoSchema.safeParse(raw ?? {})
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'taskId must be a task id'),
    })
  }
  const { decision, failed, view } = await undoMeetingDecision(
    project,
    getRouterParam(event, 'meetingId') ?? '',
    getRouterParam(event, 'decisionId') ?? '',
    { id: session.user.id, name: session.user.name },
    { taskId: parsed.data.taskId }
  )
  return createSuccessResponse({ decision, failed, ...view })
})
