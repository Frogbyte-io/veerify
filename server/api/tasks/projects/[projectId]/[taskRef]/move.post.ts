/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/move:
 *   post:
 *     tags: [Tasks]
 *     summary: Move a task on the board
 *     description: >
 *       Puts the task into `status` between `beforeId` (the card above) and `afterId` (the card below); both must be
 *       tasks already in that column. Placement uses the column as stored: right below `beforeId` when given (it wins
 *       if the anchors are stale or out of order), otherwise right above `afterId`, otherwise the end of the column.
 *       Moving into Done sets `completedAt`, moving out clears it. Project tasks: any project member, with the Tasks
 *       tool on. With `projectId` = `personal`: the caller's own personal task (`ME-n`) only; project membership and
 *       the Tasks setting do not apply. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: moveTask
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [backlog, todo, in_progress, waiting, review, done] }
 *               waitingReason: { type: string, maxLength: 200, nullable: true, description: "Why it waits (only with status waiting)" }
 *               waitingUntil: { type: string, format: date, nullable: true, description: "Date it comes back to todo by itself (only with status waiting)" }
 *               beforeId: { type: string, nullable: true }
 *               afterId: { type: string, nullable: true }
 *     responses:
 *       200: { description: The moved task }
 *       400: { description: Validation failed, or a neighbour is not in the target column }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project or task not found }
 */
import { TASK_STATUS_LABELS } from '~/lib/tasks'
import { getTask, moveTaskDetailed } from '~/server/services/tasks/tasks'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTaskSpace } from '~/server/utils/task-access'
import { moveTaskSchema } from '~/server/utils/task-input'
import { notifyTaskFollowers, publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, space } = await requireTaskSpace(event)
  const body = await validateBody(event, moveTaskSchema)
  const existing = await getTask(space, getRouterParam(event, 'taskRef') ?? '')
  if (!existing) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  const { task, statusChanged } = await moveTaskDetailed(space, existing.id, body, session.user.id)
  await publishTasksChanged(space)
  if (project && statusChanged) {
    await notifyTaskFollowers({
      task,
      projectId: project.id,
      actor: { id: session.user.id, name: session.user.name },
      event: { kind: 'status', statusLabel: TASK_STATUS_LABELS[task.status] },
    })
  }
  return createSuccessResponse(task)
})
