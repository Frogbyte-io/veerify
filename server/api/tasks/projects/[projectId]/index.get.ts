/**
 * @openapi
 * /api/tasks/projects/{projectId}:
 *   get:
 *     tags: [Tasks]
 *     summary: List tasks
 *     description: >
 *       The project's tasks (deleted ones excluded), ordered by status (backlog, todo, in_progress, waiting, review, done) and
 *       position. Filters: `status` (one or a comma list), `assignee` (a user id, `me` or `none`), `type`,
 *       `priority`, `epic` (an epic id or `none`), `feedback` (tasks linked to that post), `labels` (`none`, or up to 20
 *       comma-separated label ids: tasks with any of them), `due` (a due bucket,
 *       measured from `today`, the viewer's calendar date). `board=1` also hides Done tasks completed more than
 *       `doneRetentionDays` ago. Project tasks: any project member, with the Tasks tool on. With `projectId` =
 *       `personal`: the caller's own personal tasks (`ME-n`) only; project membership and the Tasks setting do not
 *       apply. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTasks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: query
 *         name: status
 *         schema: { type: string, description: "backlog, todo, in_progress, waiting, review or done; comma separated" }
 *       - in: query
 *         name: assignee
 *         schema: { type: string, description: "A user id, me or none" }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [bug, story, task] }
 *       - in: query
 *         name: priority
 *         schema: { type: string, enum: [none, low, medium, high, urgent] }
 *       - in: query
 *         name: epic
 *         schema: { type: string, description: "An epic id, or none for tasks without an epic" }
 *       - in: query
 *         name: feedback
 *         schema: { type: string, description: "A feedback post id: tasks linked to it" }
 *       - in: query
 *         name: labels
 *         schema: { type: string, description: "none for tasks without labels, or comma-separated label ids (up to 20): tasks carrying any of them" }
 *       - in: query
 *         name: board
 *         schema: { type: string, enum: ['1'] }
 *       - in: query
 *         name: due
 *         schema: { type: string, enum: [overdue, today, next7, later, none], description: "Due bucket: overdue (before today, not Done), today, next7 (tomorrow to today + 7), later, none (no due date)" }
 *       - in: query
 *         name: today
 *         schema: { type: string, format: date, description: "The viewer's calendar date (YYYY-MM-DD) the due bucket is measured from; the UTC date when missing" }
 *       - in: query
 *         name: area
 *         schema: { type: string, description: "An area id of the project or none, on the task's area (its own, else its epic's)" }
 *       - in: query
 *         name: readiness
 *         schema: { type: string, enum: [ready, blocked], description: "Computed: ready (todo, nothing open it needs) or blocked (todo or backlog needing an open task)" }
 *     responses:
 *       200: { description: "Array of tasks: id, projectId, number, key (VEER-31), type, status, priority, title, description, position, assignees, labels (id, name, color), epicId, epic (id, key, title), areaId (its own), area (effective: id, name, color, inherited epic|parent|null), createdByUserId, createdAt, updatedAt, completedAt" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project not found }
 */
import { listTasks } from '~/server/services/tasks/tasks'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTaskSpace } from '~/server/utils/task-access'
import { listTasksQuerySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, space } = await requireTaskSpace(event)
  const query = validateQuery(event, listTasksQuerySchema)
  return createSuccessResponse(await listTasks(space, session.user.id, query))
})
