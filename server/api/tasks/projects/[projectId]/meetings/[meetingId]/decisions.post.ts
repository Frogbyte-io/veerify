/**
 * @openapi
 * /api/tasks/projects/{projectId}/meetings/{meetingId}/decisions:
 *   post:
 *     tags: [Tasks]
 *     summary: Record a meeting decision
 *     description: >
 *       Records a decision in an open meeting (Stage 12H) and writes it to the task at once. `note` changes nothing
 *       (`on_track`, `not_now`, `keep`); `change` writes `patch` (`status`, `priority`, `dueDate`, `assigneeIds`)
 *       to `taskId`; `sort` writes up to 100 `items` (`{ taskId, patch }`, step `new`) as one decision; `create`
 *       logs a task you created during the meeting. Send `expectUpdatedAt` (per item for a sort) with the task's
 *       `updatedAt` as you showed it: a task changed since is refused with 409 (look at it again). Items that fail are returned in `failed`; the call fails only when none could be written.
 *       Returns `{ decision, failed, meeting, tasks, people, suggestedOwners }`. Any project member, with the Tasks tool
 *       on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: recordTaskMeetingDecision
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [step, action]
 *             properties:
 *               step: { type: string, enum: [wins, stuck, unowned, new, missing, recap] }
 *               action: { type: string, enum: [note, change, sort, create] }
 *               taskId: { type: string }
 *               note: { type: string, enum: [on_track, not_now, keep] }
 *               expectUpdatedAt: { type: string, format: date-time }
 *               patch:
 *                 type: object
 *                 properties:
 *                   status: { type: string, enum: [backlog, todo, in_progress, review, done] }
 *                   priority: { type: string, enum: [none, low, medium, high, urgent] }
 *                   dueDate: { type: string, format: date, nullable: true }
 *                   assigneeIds: { type: array, items: { type: string } }
 *               items:
 *                 type: array
 *                 maxItems: 100
 *                 items:
 *                   type: object
 *                   required: [taskId, patch]
 *                   properties:
 *                     taskId: { type: string }
 *                     patch: { type: object }
 *                     expectUpdatedAt: { type: string, format: date-time }
 *     responses:
 *       200: { description: The decision and the meeting }
 *       400: { description: "Validation failed, or nothing changes" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, meeting or task not found" }
 *       409: { description: "The meeting has ended, or the task changed since it was read" }
 */
import { getRouterParam } from 'h3'
import { recordMeetingDecision } from '~/server/services/tasks/meetings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { taskMeetingDecisionSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, taskMeetingDecisionSchema)
  const { decision, failed, view } = await recordMeetingDecision(
    project,
    getRouterParam(event, 'meetingId') ?? '',
    { id: session.user.id, name: session.user.name },
    body
  )
  return createSuccessResponse({ decision, failed, ...view })
})
